import type { Server, Socket } from 'socket.io';
import type { User, UserProfile } from './store.js';
import { createGroupSignaling, validIce } from './group-signaling.js';

type Participant = { user: User; socket: Socket };
type Call = {
  id: string;
  caller: Participant;
  callee: Participant;
  phase: 'ringing' | 'accepted' | 'offered' | 'answered';
  timer?: NodeJS.Timeout;
  iceCounts: Map<string, number>;
};
type Reply = (result: { ok: true } | { ok: false; code: string }) => void;

export function createCallSignaling(io: Server, profileForUser: (id: string) => UserProfile | undefined, callsOpen: () => boolean) {
  const active = new Map<string, Call>();
  function findDevice(id: string, capability: 'calls' | 'groups') {
    const room = io.sockets.adapter.rooms.get(`user:${id}`);
    return [...(room ?? [])].reverse().map(socketId => io.sockets.sockets.get(socketId))
      .find(device => device?.connected && device.handshake.auth[capability] === true);
  }
  const groups = createGroupSignaling({
    directBusy: id => active.has(id), findDevice: id => findDevice(id, 'groups'), profile: profileForUser, open: callsOpen,
  });

  function end(call: Call, reason: string, except?: Socket) {
    clearTimeout(call.timer);
    for (const { user, socket } of [call.caller, call.callee]) {
      active.delete(user.id);
      if (socket !== except) socket.emit('call:event', { id: call.id, type: 'ended', reason });
    }
  }

  function expire(call: Call, milliseconds: number, reason: string) {
    clearTimeout(call.timer);
    call.timer = setTimeout(() => end(call, reason), milliseconds);
    call.timer.unref();
  }

  function attach(socket: Socket, user: User) {
    if (socket.handshake.auth.calls !== true) return;

    let attempts = 0;
    let windowEnd = 0;
    function allowInvitation() {
      const now = Date.now();
      if (now >= windowEnd) { windowEnd = now + 30_000; attempts = 0; }
      return ++attempts <= 6;
    }
    groups.attach(socket, user, allowInvitation);
    socket.on('call:command', (data: unknown, reply: Reply) => {
      if (typeof reply !== 'function') return;
      const fail = (code: string) => reply({ ok: false, code });
      const ok = () => reply({ ok: true });
      if (typeof data !== 'object' || !data || Array.isArray(data)) return fail('INVALID');
      const { id, type, peerId, mode, sdp, candidate, sdpMid, sdpMLineIndex, reason } =
        data as Record<string, unknown>;
      if (typeof id !== 'string' || !/^[a-zA-Z0-9_-]{22}$/.test(id)) return fail('INVALID');

      if (type === 'invite') {
        if (!callsOpen()) return fail('OFFICE_CLOSED');
        if (typeof peerId !== 'string' || peerId.length > 36 || peerId === user.id ||
            (mode !== 'voice' && mode !== 'video')) return fail('INVALID');
        if (!allowInvitation()) return fail('RATE_LIMITED');
        if ([user.id, peerId].some(id => active.has(id) || groups.busy(id))) return fail('BUSY');

        const target = findDevice(peerId, 'calls');
        if (!target) return fail('UNAVAILABLE');

        const call: Call = {
          id, caller: { user, socket }, callee: { user: target.data.user as User, socket: target },
          phase: 'ringing', iceCounts: new Map(),
        };
        active.set(user.id, call);
        active.set(peerId, call);
        expire(call, 30_000, 'unanswered');
        ok();
        target.emit('call:event', { id, type: 'incoming', mode, peer: profileForUser(user.id) ?? user });
        return;
      }

      const call = active.get(user.id);
      if (!call || id !== call.id || (socket !== call.caller.socket && socket !== call.callee.socket)) {
        return fail('STALE');
      }
      const isCaller = socket === call.caller.socket;
      const peer = isCaller ? call.callee.socket : call.caller.socket;

      if (type === 'end') {
        end(call, reason === 'failed' || reason === 'unavailable' ? reason :
          call.phase === 'ringing' ? (isCaller ? 'cancelled' : 'declined') : 'ended', socket);
        return ok();
      }
      if (type === 'accept' && !isCaller && call.phase === 'ringing') {
        call.phase = 'accepted';
        expire(call, 45_000, 'setup-timeout');
        ok();
        peer.emit('call:event', { id, type: 'accepted' });
        return;
      }
      if ((type === 'offer' && isCaller && call.phase === 'accepted') ||
          (type === 'answer' && !isCaller && call.phase === 'offered')) {
        if (typeof sdp !== 'string' || !sdp.startsWith('v=0') || sdp.length > 12_000) return fail('INVALID');
        call.phase = type === 'offer' ? 'offered' : 'answered';
        if (type === 'answer') clearTimeout(call.timer);
        peer.emit('call:event', { id, type, sdp });
        return ok();
      }
      if (type === 'ice' && (isCaller ? call.phase === 'offered' || call.phase === 'answered' : call.phase === 'answered')) {
        if (!validIce({ candidate, sdpMid, sdpMLineIndex })) return fail('INVALID');
        const count = call.iceCounts.get(socket.id) ?? 0;
        if (count >= 128) return fail('INVALID');
        call.iceCounts.set(socket.id, count + 1);
        peer.emit('call:event', { id, type, candidate, sdpMid, sdpMLineIndex });
        return ok();
      }
      return fail('INVALID_STATE');
    });

    socket.once('disconnect', () => {
      const call = active.get(user.id);
      if (call && (socket === call.caller.socket || socket === call.callee.socket)) {
        end(call, 'disconnected', socket);
      }
    });
  }

  return { attach, count: () => active.size / 2 + groups.count() };
}
