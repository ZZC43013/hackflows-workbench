const params = new URLSearchParams(location.search);
const host = params.get('host') || '';
const video = document.getElementById('video');
const status = document.getElementById('status');
function useRoutableCandidates(sdp, address) {
  return sdp.replace(
    /^(a=candidate:\S+\s+\d+\s+\S+\s+\d+\s+)([^\s]+\.local)(\s+\d+\s+typ\s+host\b.*)$/gm,
    `$1${address}$3`,
  );
}


let retries = 0;
let retryTimer;
let dispose;
let stopped = false;

function startAttempt() {
  let socket;
  let peer;
  let closed = false;
  let previousTime = 0;
  let lastProgressAt = Date.now();
  let receivedFrame = false;
  let progressTimer;

  function setStatus(message, live = false, failed = false, retrying = false) {
    if (stopped) return;
    status.textContent = message;
    window.parent.postMessage({ type: 'hackflows:cam-status', message, live, failed, generation: params.get('generation'), retrying }, location.origin);
  }

  const abort = new AbortController();
  const deadline = setTimeout(() => fail('设备连接超时，请检查 USB 或 Wi-Fi 地址'), 10000);
  dispose = () => {
    if (closed) return;
    closed = true;
    clearTimeout(deadline);
    abort.abort();
    clearInterval(progressTimer);
    socket?.close();
    peer?.close();
    video.srcObject = null;
  };

  function fail(error, permanent = false) {
    if (closed || stopped) return;
    dispose();
    const reason = error?.message || error;
    if (permanent) return setStatus(reason, false, true);
    const seconds = Math.min(15, 2 ** retries++);
    setStatus(`${reason} · ${seconds} 秒后第 ${retries} 次重连`, false, false, true);
    retryTimer = setTimeout(startAttempt, seconds * 1000);
  }

  function waitForIceGathering() {
    if (peer.iceGatheringState === 'complete') return Promise.resolve();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('ICE 候选收集超时')), 12000);
      abort.signal.addEventListener('abort', () => { clearTimeout(timer); reject(new Error('连接已取消')); }, { once: true });
      const onChange = () => {
        if (peer.iceGatheringState === 'complete') {
          clearTimeout(timer);
          peer.removeEventListener('icegatheringstatechange', onChange);
          resolve();
        }
      };
      peer.addEventListener('icegatheringstatechange', onChange);
    });
  }

  async function handleOffer(offer, localAddress) {
    peer = new RTCPeerConnection({
      bundlePolicy: 'max-bundle',
      iceServers: [] // USB 和局域网直接使用本地候选,
    });
    peer.ontrack = (event) => {
      if (closed) return;
      video.srcObject = event.streams[0] || new MediaStream([event.track]);
      video.play().catch((error) => !closed && setStatus(`自动播放受阻：${error.message}`));
    };
    peer.onconnectionstatechange = () => {
      if (peer.connectionState === 'failed' || peer.connectionState === 'disconnected') {
        fail(`WebRTC ${peer.connectionState}`);
      }
    };

    await peer.setRemoteDescription(offer);
    await peer.setLocalDescription(await peer.createAnswer());
    await waitForIceGathering();
    if (closed) return;
    const sdp = useRoutableCandidates(peer.localDescription.sdp, localAddress);
    socket.send(JSON.stringify({ id: 'server', type: 'answer', sdp }));
    setStatus('已完成信令，等待视频帧…');
  }

  async function connect() {
    if (!/^\d{1,3}(\.\d{1,3}){3}$/.test(host)) return fail('设备地址必须是 IPv4', true);
    const response = await fetch(`/api/cam/route?host=${encodeURIComponent(host)}`, { cache: 'no-store', signal: abort.signal });
    const route = await response.json();
    if (closed) return;
    if (response.status === 400) return fail('请填写设备实际的局域网 IPv4 地址', true);
    if (!response.ok) throw new Error(route.error || '无法选择设备网络路由');

    clearTimeout(deadline);
    lastProgressAt = Date.now();
    const clientId = crypto.randomUUID().replaceAll('-', '').slice(0, 10);
    socket = new WebSocket(`ws://${host}:8001/${clientId}`);
    socket.onopen = () => !closed && socket.send(JSON.stringify({ id: 'server', type: 'request' }));
    socket.onmessage = async (event) => {
      try {
        const message = JSON.parse(event.data);
        if (!closed && !peer && message.type === 'offer') await handleOffer(message, route.address);
      } catch (error) {
        fail(error);
      }
    };
    socket.onerror = () => fail(`无法连接 ${host}:8001，请检查地址并启动板端「松果 CAM 视频流」`);
    socket.onclose = () => {
      if (!closed && peer?.connectionState !== 'connected') fail('设备信令已断开');
    };

    progressTimer = setInterval(() => {
      const now = Date.now();
      const frames = video.getVideoPlaybackQuality?.().totalVideoFrames ?? video.currentTime;
      if (video.videoWidth && video.videoHeight && frames > previousTime) {
        retries = 0;
        previousTime = frames;
        lastProgressAt = now;
        if (!receivedFrame && video.srcObject) {
          try { window.parent.__hackflowsAttachCamStream?.(video.srcObject, `松果 CAM (${host})`); } catch {}
        }
        receivedFrame = true;
        setStatus(`实时画面 · ${video.videoWidth}×${video.videoHeight} · ${new Date().toLocaleTimeString('zh-CN', { hour12: false })}`, true);
      } else if (now - lastProgressAt > (receivedFrame ? 2500 : 15000)) {
        fail(receivedFrame ? '视频帧已停止更新' : '首帧等待超时');
      }
    }, 500);
  }

  setStatus(`正在连接 ${host}:8001…`);
  connect().catch(error => fail(error));
}

window.addEventListener('pagehide', () => {
  stopped = true;
  clearTimeout(retryTimer);
  dispose?.();
});
window.addEventListener('pageshow', event => {
  if (event.persisted) {
    stopped = false;
    startAttempt();
  }
});
startAttempt();
