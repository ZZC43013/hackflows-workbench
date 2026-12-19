/**
 * Live video analysis for MiniCPM-V (ModelBest).
 *
 * MiniCPM-V has no WebRTC/Realtime channel.  To keep real-time video analysis
 * we continuously record short MP4/WebM clips from the camera's downscaled
 * upload stream, POST each clip to the backend `/live-video` endpoint, and feed
 * the structured result back into the same alert/overlay/history UI.  Only the
 * newest completed clip is sent if uploads fall behind, so stale frames never
 * queue up.
 */

const MIME_CANDIDATES = [
  'video/mp4;codecs=avc1.42E01E',
  'video/mp4;codecs=avc1',
  'video/mp4',
  'video/webm;codecs=vp8',
  'video/webm',
];

function pickMimeType() {
  if (typeof MediaRecorder === 'undefined') return '';
  for (const mime of MIME_CANDIDATES) {
    if (MediaRecorder.isTypeSupported(mime)) return mime;
  }
  return '';
}

function baseMime(mime) {
  return String(mime || 'video/mp4').split(';')[0] || 'video/mp4';
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function blobToBase64(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const value = String(reader.result || '');
      const comma = value.indexOf(',');
      resolve(comma >= 0 ? value.slice(comma + 1) : value);
    };
    reader.onerror = () => reject(new Error('视频片段读取失败'));
    reader.readAsDataURL(blob);
  });
}

async function responseError(response) {
  let detail = '';
  try {
    const data = await response.json();
    detail = data?.error || data?.message || '';
  } catch {
    // ignore non-JSON error body
  }
  const error = new Error(detail || `视频分析请求失败（HTTP ${response.status}）`);
  error.status = response.status;
  return error;
}

export class LiveVideoAnalyzer {
  constructor({ camera, getSessionId, getConfig, onClip, onState, onError }) {
    this.camera = camera;
    this.getSessionId = getSessionId || (() => null);
    this.getConfig = getConfig || (() => ({}));
    this.onClip = onClip || (() => {});
    this.onState = onState || (() => {});
    this.onError = onError || (() => {});
    this._active = false;
    this._generation = 0;
    this._recorder = null;
    this._pending = null;
    this._uploading = false;
    this._abort = null;
    this._mime = '';
    this._clipCount = 0;
    this._uploaded = 0;
    this._dropped = 0;
    this._lastLatencyMs = null;
    this._lastError = '';
    this._startedAt = 0;
    this._consecutiveRecordErrors = 0;
  }

  get active() {
    return this._active;
  }

  get state() {
    return {
      active: this._active,
      uploading: this._uploading,
      pending: Boolean(this._pending),
      clipCount: this._clipCount,
      uploaded: this._uploaded,
      dropped: this._dropped,
      lastLatencyMs: this._lastLatencyMs,
      lastError: this._lastError,
      mime: this._mime,
      startedAt: this._startedAt,
    };
  }

  _emit() {
    this.onState(this.state);
  }

  _stream() {
    const stream = this.camera?.sendStreamForModel;
    if (!stream) return null;
    if (!stream.getVideoTracks().some((track) => track.readyState === 'live')) return null;
    return stream;
  }

  start() {
    if (this._active) return;
    if (!this.camera?.active) throw new Error('请先启动摄像头');
    if (!this._stream()) throw new Error('摄像头上传视频轨尚未就绪');
    const mime = pickMimeType();
    if (!mime) throw new Error('当前浏览器不支持 MP4/WebM 视频录制');
    this._mime = mime;
    this._active = true;
    this._generation += 1;
    this._pending = null;
    this._uploading = false;
    this._lastError = '';
    this._startedAt = Date.now();
    this._consecutiveRecordErrors = 0;
    this._emit();
    void this._recordLoop(this._generation);
  }

  stop() {
    if (!this._active) return;
    this._active = false;
    this._generation += 1;
    this._pending = null;
    if (this._abort) {
      try {
        this._abort.abort();
      } catch {
        // ignore
      }
      this._abort = null;
    }
    const recorder = this._recorder;
    this._recorder = null;
    if (recorder && recorder.state !== 'inactive') {
      try {
        recorder.stop();
      } catch {
        // ignore
      }
    }
    this._emit();
  }

  async _recordLoop(generation) {
    while (this._active && generation === this._generation) {
      let clip;
      try {
        clip = await this._recordClip();
      } catch (error) {
        if (!this._active || generation !== this._generation) break;
        this._consecutiveRecordErrors += 1;
        this._lastError = error?.message || String(error);
        this._emit();
        if (this._consecutiveRecordErrors >= 3) {
          this._active = false;
          this.onError(this._lastError);
          this._emit();
          break;
        }
        await delay(250);
        continue;
      }
      if (!clip) continue;
      if (!this._active || generation !== this._generation) break;
      this._consecutiveRecordErrors = 0;
      this._clipCount += 1;
      if (this._pending) this._dropped += 1;
      this._pending = clip;
      this._emit();
      this._pump(generation);
    }
  }

  async _recordClip() {
    const stream = this._stream();
    if (!stream) throw new Error('摄像头视频轨已结束');
    const config = this.getConfig()?.liveVideo || {};
    const clipMs = Math.max(800, Math.min(5000, Math.round((Number(config.clipSeconds) || 1.5) * 1000)));
    const recorder = new MediaRecorder(stream, {
      mimeType: this._mime,
      videoBitsPerSecond: 1_200_000,
    });
    const chunks = [];
    const stopped = new Promise((resolve, reject) => {
      let settled = false;
      const finish = () => {
        if (settled) return;
        settled = true;
        resolve();
      };
      recorder.ondataavailable = (event) => {
        if (event.data && event.data.size) chunks.push(event.data);
      };
      recorder.onstop = finish;
      recorder.onerror = (event) => {
        if (settled) return;
        settled = true;
        reject(new Error(event?.error?.message || '视频录制失败'));
      };
    });
    const startedAt = Date.now();
    const started = performance.now();
    this._recorder = recorder;
    recorder.start();
    await delay(clipMs);
    if (recorder.state !== 'inactive') {
      try {
        recorder.stop();
      } catch {
        // The recorder may already be stopping.
      }
    }
    await stopped;
    if (this._recorder === recorder) this._recorder = null;
    if (!chunks.length) throw new Error('没有录到视频数据');
    const blob = new Blob(chunks, { type: recorder.mimeType || this._mime });
    if (!blob.size) throw new Error('视频片段为空');
    const b64 = await blobToBase64(blob);
    const actualMime = baseMime(recorder.mimeType || this._mime);
    return {
      b64,
      mime: actualMime,
      bytes: blob.size,
      durationMs: Math.round(performance.now() - started),
      capturedAt: startedAt,
      width: this.camera.video.videoWidth || null,
      height: this.camera.video.videoHeight || null,
    };
  }

  _pump(generation) {
    if (this._uploading || !this._pending || !this._active) return;
    const sessionId = this.getSessionId();
    if (!sessionId) {
      this._lastError = '视觉会话尚未就绪';
      this._emit();
      return;
    }
    const clip = this._pending;
    this._pending = null;
    this._uploading = true;
    this._lastError = '';
    const controller = new AbortController();
    this._abort = controller;
    const started = performance.now();
    this._emit();
    fetch(`/api/vision/sessions/${sessionId}/live-video`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        video: `data:${clip.mime};base64,${clip.b64}`,
        durationMs: clip.durationMs,
        capturedAt: clip.capturedAt,
        width: clip.width,
        height: clip.height,
      }),
      signal: controller.signal,
    })
      .then(async (response) => {
        if (!response.ok) throw await responseError(response);
        return response.json();
      })
      .then((data) => {
        if (!data?.ok) throw new Error(data?.error || '视频分析返回异常');
        if (!this._active || generation !== this._generation) return;
        this._uploaded += 1;
        this._lastLatencyMs = Math.round(performance.now() - started);
        this.onClip(data, clip);
      })
      .catch((error) => {
        if (error?.name === 'AbortError') return;
        this._dropped += 1;
        this._lastError = error?.message || String(error);
        this.onError(this._lastError);
      })
      .finally(() => {
        if (this._abort === controller) this._abort = null;
        this._uploading = false;
        this._emit();
        if (this._active && generation === this._generation) this._pump(generation);
      });
  }
}
