export function canCall() {
  return Boolean(window.isSecureContext && navigator.mediaDevices?.getUserMedia && window.RTCPeerConnection);
}

const explanations = {
  OFFICE_CLOSED: 'Calls are available during working hours.',
  UNAVAILABLE: 'The contact is unavailable. Ask them to open NetConnect.',
  BUSY: 'Someone is already in a call.',
  RATE_LIMITED: 'Too many attempts. Try again shortly.',
  STALE: 'The call has ended.',
  declined: 'The call was declined.',
  cancelled: 'The call was canceled.',
  unanswered: 'No answer.',
  disconnected: 'The call connection was lost.',
  unavailable: 'The other device could not access its camera or microphone.',
  failed: 'The media connection failed.',
  'setup-timeout': 'The media connection timed out.',
  ended: 'The call ended.',
};

function explain(error) {
  if (error.name === 'NotAllowedError') return 'Allow microphone or camera access in your browser.';
  if (error.name === 'NotFoundError') return 'No microphone or camera was found.';
  if (error.name === 'NotReadableError') return 'The microphone or camera is unavailable. Check whether another app is using it.';
  return explanations[error.code] ?? 'The call failed. Check your connection and try again.';
}

export function mountCalls(socket, makeId, getPeer, $, report, groupBusy, onChange) {
  const supported = canCall();
  const dialog = $('#call-dialog');
  const controls = $('#call-actions');
  const hint = $('#call-hint');
  const voice = $('#voice-call');
  const video = $('#video-call');
  const accept = $('#call-accept');
  const end = $('#call-end');
  const mute = $('#call-mute');
  const camera = $('#call-camera');
  const play = $('#call-play');
  const state = $('#call-state');
  const media = $('#call-media');
  const localVideo = $('#call-local-video');
  const remoteVideo = $('#call-remote-video');
  const remoteAudio = $('#call-remote-audio');
  let current;

  function update() {
    controls.hidden = !getPeer();
    voice.disabled = video.disabled = !supported || !socket?.connected || !!current || groupBusy();
    hint.textContent = !supported ? 'Use a browser that supports calls and trusts the NetConnect HTTPS certificate.' :
      !socket?.connected ? 'Waiting for the live connection.' : '';
    hint.hidden = controls.hidden || !hint.textContent;
  }

  function arm(call, duration, callback) {
    clearTimeout(call.timer);
    call.timer = setTimeout(() => { if (current === call) callback(); }, duration);
  }

  async function command(call, type, fields = {}) {
    if (!socket.connected) throw new Error('Socket disconnected');
    const result = await socket.timeout(5000).emitWithAck('call:command', { ...fields, id: call.id, type });
    if (!result?.ok) throw Object.assign(new Error('Call command rejected'), { code: result?.code });
  }

  function finish(call, message, error = false, reason) {
    if (current !== call) return;
    current = undefined;
    clearTimeout(call.timer);
    if (reason && socket.connected) void command(call, 'end', { reason }).catch(() => {});
    call.connection?.close();
    for (const track of call.stream?.getTracks() ?? []) track.stop();
    for (const player of [localVideo, remoteVideo, remoteAudio]) player.srcObject = null;
    dialog.close();
    update();
    onChange();
    report(message, error);
  }

  function fail(call, error) {
    const mediaUnavailable = ['NotAllowedError', 'NotFoundError', 'NotReadableError'].includes(error.name);
    finish(call, explain(error), true, mediaUnavailable ? 'unavailable' : 'failed');
  }

  function begin(id, peer, mode, incoming) {
    const call = { id, mode, incoming, pending: Promise.resolve(), localIce: [], remoteIce: [], sentDescription: false };
    current = call;
    report('');
    $('#call-title').textContent = mode === 'video' ? 'Video call' : 'Voice call';
    $('#call-peer').textContent = peer.displayName ?? peer.username;
    state.textContent = incoming ? 'Incoming call…' : 'Calling…';
    accept.hidden = !incoming;
    accept.disabled = false;
    labelIcon(end, 'hangup', incoming ? 'Decline call' : 'Cancel call');
    labelIcon(mute, 'mic', 'Mute microphone');
    labelIcon(camera, 'video', 'Turn camera off');
    media.hidden = mode !== 'video';
    localVideo.hidden = play.hidden = mute.hidden = camera.hidden = true;
    mute.setAttribute('aria-pressed', 'false');
    camera.setAttribute('aria-pressed', 'false');
    dialog.showModal();
    update();
    onChange();
    arm(call, 35_000, () => finish(call, explanations.unanswered, false, 'ended'));
    return call;
  }

  function connecting(call) {
    accept.hidden = true;
    labelIcon(end, 'hangup', 'End call');
    state.textContent = 'Connecting…';
    arm(call, 46_000, () => finish(call, explanations['setup-timeout'], true, 'failed'));
  }

  function enqueue(call, work) {
    call.pending = call.pending.then(() => { if (current === call) return work(); }).catch(error => fail(call, error));
  }

  async function prepare(call) {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true, video: call.mode === 'video' });
    if (current !== call) {
      for (const track of stream.getTracks()) track.stop();
      return;
    }
    call.stream = stream;
    for (const track of stream.getTracks()) {
      track.addEventListener('ended', () => {
        const device = track.kind === 'video' ? 'The camera' : 'The microphone';
        finish(call, `${device} stopped working. Check the device and try again.`, true, 'unavailable');
      });
    }
    if (stream.getTracks().some(track => track.readyState === 'ended')) {
      throw new DOMException('Capture device stopped', 'NotReadableError');
    }
    mute.hidden = false;
    if (call.mode === 'video') {
      camera.hidden = localVideo.hidden = false;
      localVideo.srcObject = new MediaStream(stream.getVideoTracks());
    }
    const connection = new RTCPeerConnection({ iceServers: [] });
    call.connection = connection;
    connection.ontrack = ({ track }) => {
      if (current !== call) return;
      const remote = track.kind === 'video' ? remoteVideo : remoteAudio;
      remote.srcObject = new MediaStream([track]);
      if (remote === remoteAudio) {
        remote.play().catch(() => { if (current === call) play.hidden = false; });
      }
    };
    connection.onicecandidate = ({ candidate }) => {
      if (!candidate || current !== call) return;
      const { candidate: value, sdpMid, sdpMLineIndex } = candidate;
      const fields = { candidate: value, sdpMid, sdpMLineIndex };
      if (call.sentDescription) enqueue(call, () => command(call, 'ice', fields));
      else call.localIce.push(fields);
    };
    connection.onconnectionstatechange = () => {
      if (current !== call) return;
      if (connection.connectionState === 'connected') {
        clearTimeout(call.timer);
        state.textContent = 'Connected';
      } else if (connection.connectionState === 'disconnected') {
        state.textContent = 'Reconnecting…';
        arm(call, 8000, () => finish(call, explanations.disconnected, true, 'failed'));
      } else if (connection.connectionState === 'failed') {
        finish(call, explanations.failed, true, 'failed');
      }
    };
    for (const track of stream.getTracks()) connection.addTrack(track, stream);
    return connection;
  }

  async function sendDescription(call, description) {
    await call.connection.setLocalDescription(description);
    if (current !== call) return;
    await command(call, description.type, { sdp: call.connection.localDescription.sdp });
    if (current !== call) return;
    call.sentDescription = true;
    for (const fields of call.localIce.splice(0)) enqueue(call, () => command(call, 'ice', fields));
  }

  async function setRemote(call, { type, sdp }) {
    await call.connection.setRemoteDescription({ type, sdp });
    for (const fields of call.remoteIce.splice(0)) {
      if (current !== call) return;
      await call.connection.addIceCandidate(fields);
    }
  }

  async function start(mode) {
    const peer = getPeer();
    if (!supported || !socket?.connected || !peer || current || groupBusy()) return;
    const call = begin(makeId(), peer, mode, false);
    try { await command(call, 'invite', { peerId: peer.id, mode }); }
    catch (error) { fail(call, error); }
  }

  voice.addEventListener('click', () => void start('voice'));
  video.addEventListener('click', () => void start('video'));
  accept.addEventListener('click', () => {
    const call = current;
    if (!call || accept.hidden) return;
    connecting(call);
    enqueue(call, async () => { await command(call, 'accept'); });
  });
  const hangUp = () => { if (current) finish(current, 'You ended the call.', false, 'ended'); };
  end.addEventListener('click', hangUp);
  dialog.addEventListener('cancel', event => { event.preventDefault(); hangUp(); });
  play.addEventListener('click', async () => {
    const call = current;
    if (!call) return;
    try {
      await remoteAudio.play();
      if (current === call) play.hidden = true;
    } catch (error) { fail(call, error); }
  });
  mute.addEventListener('click', () => {
    const track = current?.stream?.getAudioTracks()[0];
    if (!track) return;
    track.enabled = !track.enabled;
    labelIcon(mute, track.enabled ? 'mic' : 'muted', track.enabled ? 'Mute microphone' : 'Unmute microphone');
    mute.setAttribute('aria-pressed', String(!track.enabled));
  });
  camera.addEventListener('click', () => {
    const track = current?.stream?.getVideoTracks()[0];
    if (!track) return;
    track.enabled = !track.enabled;
    labelIcon(camera, track.enabled ? 'video' : 'cameraOff', track.enabled ? 'Turn camera off' : 'Turn camera on');
    camera.setAttribute('aria-pressed', String(!track.enabled));
    localVideo.hidden = !track.enabled;
  });
  socket?.on('call:event', event => {
    if (event.type === 'incoming' && groupBusy()) {
      void command(event, 'end', { reason: 'unavailable' }).catch(() => {});
      return;
    }
    if (event.type === 'incoming' && supported && !current && !groupBusy()) {
      begin(event.id, event.peer, event.mode, true);
      return;
    }
    const call = current;
    if (!call || call.id !== event.id) return;
    if (event.type === 'ended') {
      finish(call, explanations[event.reason] ?? explanations.ended);
      return;
    }
    enqueue(call, async () => {
      if (event.type === 'accepted' || event.type === 'offer') {
        if (event.type === 'accepted') connecting(call);
        const connection = await prepare(call);
        if (!connection || current !== call) return;
        if (event.type === 'offer') await setRemote(call, event);
        if (current !== call) return;
        const description = await (event.type === 'accepted' ? connection.createOffer() : connection.createAnswer());
        if (current === call) await sendDescription(call, description);
      } else if (event.type === 'answer') {
        await setRemote(call, event);
      } else if (event.type === 'ice') {
        const { candidate, sdpMid, sdpMLineIndex } = event;
        const fields = { candidate, sdpMid, sdpMLineIndex };
        if (call.connection?.remoteDescription) await call.connection.addIceCandidate(fields);
        else call.remoteIce.push(fields);
      }
    });
  });
  socket?.on('connect', update);
  socket?.on('disconnect', () => {
    if (current) finish(current, explanations.disconnected, true);
    update();
  });
  window.addEventListener('pagehide', hangUp);
  update();
  return { update, busy: () => !!current };
}
import { labelIcon } from './icons.js';
