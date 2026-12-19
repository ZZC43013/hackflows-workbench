const params = new URLSearchParams(location.search);
const host = params.get('host') || '';
const video = document.getElementById('video');
const status = document.getElementById('status');
let socket;
let peer;
let closed = false;
let previousTime = -1;
let lastProgressAt = Date.now();
let receivedFrame = false;
let progressTimer;

function setStatus(message, live = false, failed = false) {
  status.textContent = message;
  window.parent.postMessage({ type: 'hackflows:cam-status', message, live, failed }, location.origin);
}

function fail(error) {
  if (closed) return;
  closed = true;
  clearInterval(progressTimer);
  socket?.close();
  peer?.close();
  video.srcObject = null;
  setStatus(`未连接：${error?.message || error}`, false, true);
}

function waitForIceGathering() {
  if (peer.iceGatheringState === 'complete') return Promise.resolve();
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('ICE 候选收集超时')), 12000);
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

function useRoutableCandidates(sdp, address) {
  return sdp.replace(
    /^(a=candidate:\S+\s+\d+\s+\S+\s+\d+\s+)([^\s]+\.local)(\s+\d+\s+typ\s+host\b.*)$/gm,
    `$1${address}$3`,
  );
}

async function handleOffer(offer, localAddress) {
  peer = new RTCPeerConnection({
    bundlePolicy: 'max-bundle',
    iceServers: [{ urls: ['stun:stun.l.google.com:19302'] }],
  });
  peer.ontrack = (event) => {
    video.srcObject = event.streams[0];
    video.play().catch((error) => setStatus(`自动播放受阻：${error.message}`));
  };
  peer.onconnectionstatechange = () => {
    if (peer.connectionState === 'failed' || peer.connectionState === 'disconnected') {
      fail(`WebRTC ${peer.connectionState}`);
    }
  };

  await peer.setRemoteDescription(offer);
  await peer.setLocalDescription(await peer.createAnswer());
  await waitForIceGathering();
  const sdp = useRoutableCandidates(peer.localDescription.sdp, localAddress);
  socket.send(JSON.stringify({ id: 'server', type: 'answer', sdp }));
  setStatus('已完成信令，等待视频帧…');
}

async function connect() {
  if (!/^\d{1,3}(\.\d{1,3}){3}$/.test(host)) throw new Error('设备地址必须是 IPv4');
  const response = await fetch(`/api/cam/route?host=${encodeURIComponent(host)}`, { cache: 'no-store' });
  const route = await response.json();
  if (!response.ok) throw new Error(route.error || '无法选择设备网络路由');

  const clientId = crypto.randomUUID().replaceAll('-', '').slice(0, 10);
  socket = new WebSocket(`ws://${host}:8001/${clientId}`);
  socket.onopen = () => socket.send(JSON.stringify({ id: 'server', type: 'request' }));
  socket.onmessage = async (event) => {
    try {
      const message = JSON.parse(event.data);
      if (message.type === 'offer') await handleOffer(message, route.address);
    } catch (error) {
      fail(error);
    }
  };
  socket.onerror = () => fail('WebRTC 信令连接失败');
  socket.onclose = () => {
    if (!closed && peer?.connectionState !== 'connected') fail('设备信令已断开');
  };

  progressTimer = setInterval(() => {
    const now = Date.now();
    if (video.videoWidth && video.videoHeight && video.currentTime > previousTime) {
      previousTime = video.currentTime;
      lastProgressAt = now;
      receivedFrame = true;
      setStatus(`实时画面 · ${video.videoWidth}×${video.videoHeight} · ${new Date().toLocaleTimeString('zh-CN', { hour12: false })}`, true);
    } else if (now - lastProgressAt > (receivedFrame ? 2500 : 15000)) {
      fail(receivedFrame ? '视频帧已停止更新' : '首帧等待超时');
    }
  }, 500);
}

connect().catch(fail);
window.addEventListener('pagehide', () => {
  closed = true;
  clearInterval(progressTimer);
  socket?.close();
  peer?.close();
  video.srcObject = null;
});
