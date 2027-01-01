import { canCall } from './calls.js';
import { labelIcon } from './icons.js';

export function mountGroupCalls(socket, makeId, getPeers, directBusy, report, $, onChange) {
  const picker = $('#group-picker');
  const invite = $('#group-invite');
  const room = $('#group-room');
  const buttons = room.querySelectorAll('button');
  const [accept, mute, camera, end] = buttons;
  const grid = $('#group-media');
  const state = $('#group-state');
  let call;

  function update() {
    invite.disabled = !canCall() || !socket?.connected || !!call || directBusy();
  }

  async function send(active, type, data = {}) {
    if (!socket.connected) throw new Error('The server connection was lost.');
    const response = await socket.timeout(5000).emitWithAck('group:command', { ...data, id: active.id, type });
    if (!response?.ok) {
      const messages = { UNAVAILABLE: 'Open the latest NetConnect on every invited device.', BUSY: 'Someone is already in a call.',
        OFFICE_CLOSED: 'New calls are available during working hours.', STALE: 'This participant has left the call.', RATE_LIMITED: 'Try again in a moment.' };
      throw Object.assign(new Error(messages[response?.code] ?? 'The call could not be set up.'), { code: response?.code });
    }
  }

  function release(peer) {
    peer.connection?.close();
    peer.tile.remove();
  }

  function finish(active, message, tellServer = true, error = false) {
    if (active !== call) return;
    call = undefined;
    if (tellServer && socket.connected) void send(active, 'end').catch(() => {});
    clearTimeout(active.timeout);
    for (const peer of active.peers.values()) release(peer);
    for (const track of active.stream?.getTracks() ?? []) track.stop();
    grid.replaceChildren();
    room.close();
    update();
    onChange();
    report(message, error);
  }

  function task(active, work) {
    active.queue = active.queue.then(() => { if (call === active) return work(); }).catch(error => {
      if (error.code !== 'STALE') finish(active, error.message, true, true);
    });
  }

  function video(tile, track, muted = false) {
    const player = document.createElement(track.kind === 'video' ? 'video' : 'audio');
    player.autoplay = true;
    player.playsInline = true;
    player.muted = muted;
    player.srcObject = new MediaStream([track]);
    tile.prepend(player);
    void player.play().catch(() => { player.controls = true; });
  }

  function tile(name) {
    const container = document.createElement('div');
    const label = document.createElement('strong');
    label.textContent = name;
    container.append(label);
    grid.append(container);
    return container;
  }

  async function media(active) {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true, video: active.mode === 'video'
      ? { width: { ideal: 640 }, height: { ideal: 360 }, frameRate: { ideal: 20 } } : false });
    if (call !== active) { for (const track of stream.getTracks()) track.stop(); return false; }
    active.stream = stream;
    for (const track of stream.getTracks()) track.addEventListener('ended', () => finish(active, 'A media device stopped.', true, true));
    const self = tile('You');
    if (stream.getVideoTracks()[0]) video(self, stream.getVideoTracks()[0], true);
    mute.hidden = false;
    camera.hidden = active.mode !== 'video';
    return true;
  }

  function begin(id, mode, incoming) {
    const active = { id, mode, peers: new Map(), queue: Promise.resolve(), stream: null };
    call = active;
    report('');
    $('#group-title').textContent = mode === 'video' ? 'Group video call' : 'Group voice call';
    state.textContent = incoming ? `${incoming} is inviting you.` : 'Waiting for participants…';
    accept.hidden = !incoming;
    mute.hidden = camera.hidden = true;
    labelIcon(mute, 'mic', 'Mute microphone');
    labelIcon(camera, 'video', 'Turn camera off');
    mute.setAttribute('aria-pressed', 'false');
    camera.setAttribute('aria-pressed', 'false');
    room.showModal();
    active.timeout = setTimeout(() => finish(active, 'No media connection was established.', true, true), 45_000);
    update();
    onChange();
    return active;
  }

  function sendIce(active, peer, candidate) {
    return send(active, 'ice', { peerId: peer.id, ...candidate });
  }

  async function description(active, peer, value) {
    await peer.connection.setLocalDescription(value);
    if (call !== active || !active.peers.has(peer.id)) return;
    await send(active, value.type, { peerId: peer.id, sdp: peer.connection.localDescription.sdp });
    peer.sent = true;
    for (const ice of peer.local.splice(0)) await sendIce(active, peer, ice);
  }

  async function addPeer(active, profile, offer) {
    const connection = new RTCPeerConnection({ iceServers: [] });
    const peer = { id: profile.id, connection, local: [], remote: [], tile: tile(profile.displayName ?? profile.username) };
    active.peers.set(peer.id, peer);
    connection.onicecandidate = ({ candidate }) => {
      if (!candidate || active !== call) return;
      const { candidate: value, sdpMid, sdpMLineIndex } = candidate;
      const ice = { candidate: value, sdpMid, sdpMLineIndex };
      if (peer.sent) task(active, () => sendIce(active, peer, ice));
      else peer.local.push(ice);
    };
    connection.ontrack = ({ track }) => { if (active === call) video(peer.tile, track, track.kind === 'video'); };
    connection.onconnectionstatechange = () => {
      if (active !== call || active.peers.get(peer.id) !== peer) return;
      if (connection.connectionState === 'connected') {
        clearTimeout(active.timeout);
        peer.tile.dataset.link = 'connected';
        state.textContent = 'Connected';
      } else if (connection.connectionState === 'failed') {
        peer.tile.dataset.link = 'failed';
        if ([...active.peers.values()].every(item => item.connection.connectionState === 'failed')) {
          finish(active, 'Media could not connect. Check the local network.', true, true);
        }
      }
    };
    for (const track of active.stream.getTracks()) connection.addTrack(track, active.stream);
    if (offer) await description(active, peer, await connection.createOffer());
  }

  invite.addEventListener('click', () => {
    if (invite.disabled) return;
    const list = $('#group-contacts');
    list.replaceChildren(...getPeers().map(profile => {
      const row = document.createElement('label');
      row.className = 'choice';
      row.append(Object.assign(document.createElement('input'), { type: 'checkbox', name: 'peer', value: profile.id }),
        profile.displayName ?? profile.username);
      return row;
    }));
    $('#group-picker-error').textContent = '';
    picker.showModal();
  });
  $('#group-form').addEventListener('submit', event => {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const peerIds = data.getAll('peer');
    if (peerIds.length < 2 || peerIds.length > 3 || directBusy() || call) {
      $('#group-picker-error').textContent = 'Choose two or three contacts when you are free to call.';
      return;
    }
    picker.close();
    const mode = event.submitter?.value === 'video' ? 'video' : 'voice';
    const active = begin(makeId(), mode);
    task(active, async () => { if (await media(active)) await send(active, 'invite', { mode, peerIds }); });
  });
  accept.addEventListener('click', () => {
    const active = call;
    if (!active || accept.hidden) return;
    accept.hidden = true;
    state.textContent = 'Connecting…';
    task(active, async () => { if (await media(active)) await send(active, 'accept'); });
  });
  function toggle(kind, button) {
    const track = call?.stream?.getTracks().find(track => track.kind === kind);
    if (!track) return;
    track.enabled = !track.enabled;
    if (kind === 'audio') labelIcon(button, track.enabled ? 'mic' : 'muted', track.enabled ? 'Mute microphone' : 'Unmute microphone');
    else labelIcon(button, track.enabled ? 'video' : 'cameraOff', track.enabled ? 'Turn camera off' : 'Turn camera on');
    button.setAttribute('aria-pressed', String(!track.enabled));
  }
  mute.addEventListener('click', () => toggle('audio', mute));
  camera.addEventListener('click', () => toggle('video', camera));
  const leave = () => { if (call) finish(call, 'You left the group call.'); };
  end.addEventListener('click', leave);
  room.addEventListener('cancel', event => { event.preventDefault(); leave(); });
  window.addEventListener('pagehide', leave);

  socket?.on('group:event', event => {
    if (event.type === 'incoming') {
      if (call || directBusy() || !canCall()) { void send(event, 'end').catch(() => {}); return; }
      if (picker.open) picker.close();
      begin(event.id, event.mode, event.peer.displayName ?? event.peer.username);
      return;
    }
    const active = call;
    if (!active || event.id !== active.id) return;
    if (event.type === 'ended') {
      finish(active, event.reason === 'unanswered' ? 'No one answered.' : 'The group call ended.', false);
      return;
    }
    task(active, async () => {
      if (event.type === 'peer') { await addPeer(active, event.peer, event.offer); return; }
      const peer = active.peers.get(event.peerId);
      if (!peer) return;
      if (event.type === 'left') { active.peers.delete(peer.id); release(peer); return; }
      if (event.type === 'offer' || event.type === 'answer') {
        await peer.connection.setRemoteDescription({ type: event.type, sdp: event.sdp });
        for (const ice of peer.remote.splice(0)) await peer.connection.addIceCandidate(ice);
        if (event.type === 'offer' && active === call) await description(active, peer, await peer.connection.createAnswer());
      } else if (event.type === 'ice') {
        const { candidate, sdpMid, sdpMLineIndex } = event;
        const ice = { candidate, sdpMid, sdpMLineIndex };
        if (peer.connection.remoteDescription) await peer.connection.addIceCandidate(ice);
        else peer.remote.push(ice);
      }
    });
  });
  socket?.on('connect', update);
  socket?.on('disconnect', () => { if (call) finish(call, 'The server connection was lost.', false, true); update(); });
  update();
  return { update, busy: () => !!call };
}
