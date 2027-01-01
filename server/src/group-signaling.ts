import type { Socket } from 'socket.io';
import type { User, UserProfile } from './store.js';

type Reply = (result: { ok: true } | { ok: false; code: string }) => void;
type Member = { socket: Socket; user: User; joined: boolean };
type Link = { offerer: string; phase: 'new' | 'offered' | 'answered'; ice: Map<string, number> };
type Room = { id: string; host: string; people: Map<string, Member>; links: Map<string, Link>; timer?: NodeJS.Timeout };

const linkKey = (one: string, two: string) => [one, two].sort().join(':');

export function validIce({ candidate, sdpMid, sdpMLineIndex }: Record<string, unknown>) {
  return typeof candidate === 'string' && candidate.startsWith('candidate:') && candidate.length <= 2048 &&
    (sdpMid === null || (typeof sdpMid === 'string' && sdpMid.length <= 64)) &&
    (sdpMLineIndex === null || (typeof sdpMLineIndex === 'number' && Number.isInteger(sdpMLineIndex) && sdpMLineIndex >= 0 && sdpMLineIndex <= 15)) &&
    (sdpMid !== null || sdpMLineIndex !== null);
}

export function createGroupSignaling(dependencies: {
  directBusy: (id: string) => boolean;
  findDevice: (id: string) => Socket | undefined;
  profile: (id: string) => UserProfile | undefined;
  open: () => boolean;
}) {
  const groups = new Map<string, Room>();
  const reservations = new Map<string, Room>();
  const notify = (member: Member, room: Room, type: string, data = {}) =>
    member.socket.emit('group:event', { ...data, id: room.id, type });

  function close(room: Room, reason: string) {
    clearTimeout(room.timer);
    groups.delete(room.id);
    for (const [id, member] of room.people) {
      reservations.delete(id);
      notify(member, room, 'ended', { reason });
    }
    room.people.clear();
    room.links.clear();
  }

  function leave(room: Room, userId: string, reason: string) {
    room.people.delete(userId);
    reservations.delete(userId);
    const joined = [...room.people.values()].filter(member => member.joined);
    if (!joined.length || (joined.length < 2 && (userId === room.host || joined.length === room.people.size))) {
      close(room, reason);
      return;
    }
    for (const other of room.people.values()) {
      room.links.delete(linkKey(userId, other.user.id));
      if (other.joined) notify(other, room, 'left', { peerId: userId });
    }
  }

  function attach(socket: Socket, user: User, allowInvitation: () => boolean) {
    if (socket.handshake.auth.groups !== true) return;
    socket.on('group:command', (data: unknown, reply: Reply) => {
      if (typeof reply !== 'function') return;
      const fail = (code: string) => reply({ ok: false, code });
      const ok = () => reply({ ok: true });
      if (!data || typeof data !== 'object' || Array.isArray(data)) return fail('INVALID');
      const fields = data as Record<string, unknown>;
      const { id, type, peerIds, peerId, mode, sdp, candidate, sdpMid, sdpMLineIndex } = fields;
      if (typeof id !== 'string' || !/^[a-zA-Z0-9_-]{22}$/.test(id)) return fail('INVALID');

      if (type === 'invite') {
        if (!dependencies.open()) return fail('OFFICE_CLOSED');
        if (groups.has(id) || !Array.isArray(peerIds) || peerIds.length < 2 || peerIds.length > 3 ||
            new Set(peerIds).size !== peerIds.length || peerIds.some(id => typeof id !== 'string' || id.length > 36 || id === user.id) ||
            (mode !== 'voice' && mode !== 'video')) return fail('INVALID');
        if (!allowInvitation()) return fail('RATE_LIMITED');
        if ([user.id, ...peerIds].some(id => reservations.has(id) || dependencies.directBusy(id))) return fail('BUSY');
        const targets = peerIds.map(id => dependencies.findDevice(id));
        if (targets.some(target => !target)) return fail('UNAVAILABLE');

        const room: Room = { id, host: user.id, people: new Map(), links: new Map() };
        room.people.set(user.id, { socket, user, joined: true });
        for (const device of targets as Socket[]) {
          const target = device.data.user as User;
          room.people.set(target.id, { socket: device, user: target, joined: false });
        }
        groups.set(id, room);
        for (const id of room.people.keys()) reservations.set(id, room);
        room.timer = setTimeout(() => {
          for (const member of room.people.values()) {
            if (member.joined) continue;
            notify(member, room, 'ended', { reason: 'unanswered' });
            if (groups.has(room.id)) leave(room, member.user.id, 'unanswered');
          }
        }, 30_000);
        room.timer.unref();
        ok();
        for (const member of room.people.values()) {
          if (!member.joined) notify(member, room, 'incoming', { peer: dependencies.profile(user.id) ?? user, mode });
        }
        return;
      }

      const room = reservations.get(user.id);
      const member = room?.people.get(user.id);
      if (!room || room.id !== id || member?.socket !== socket) return fail('STALE');
      if (type === 'end') {
        leave(room, user.id, member.joined ? 'ended' : 'declined');
        return ok();
      }
      if (type === 'accept' && !member.joined) {
        member.joined = true;
        ok();
        for (const other of room.people.values()) {
          if (!other.joined || other === member) continue;
          room.links.set(linkKey(user.id, other.user.id), { offerer: user.id, phase: 'new', ice: new Map() });
          notify(other, room, 'peer', { peer: dependencies.profile(user.id) ?? user, offer: false });
          notify(member, room, 'peer', { peer: dependencies.profile(other.user.id) ?? other.user, offer: true });
        }
        return;
      }

      const target = typeof peerId === 'string' && room.people.get(peerId);
      const link = target && room.links.get(linkKey(user.id, target.user.id));
      if (!member.joined || !target || !target.joined || !link) return fail('STALE');
      const isOfferer = user.id === link.offerer;
      if ((type === 'offer' && isOfferer && link.phase === 'new') || (type === 'answer' && !isOfferer && link.phase === 'offered')) {
        if (typeof sdp !== 'string' || !sdp.startsWith('v=0') || sdp.length > 12_000) return fail('INVALID');
        link.phase = type === 'offer' ? 'offered' : 'answered';
        notify(target, room, type, { peerId: user.id, sdp });
        return ok();
      }
      if (type === 'ice' && (link.phase === 'answered' || (isOfferer && link.phase === 'offered'))) {
        const count = link.ice.get(user.id) ?? 0;
        if (!validIce(fields) || count >= 128) return fail('INVALID');
        link.ice.set(user.id, count + 1);
        notify(target, room, type, { peerId: user.id, candidate, sdpMid, sdpMLineIndex });
        return ok();
      }
      return fail('INVALID_STATE');
    });

    socket.once('disconnect', () => {
      const room = reservations.get(user.id);
      if (room?.people.get(user.id)?.socket === socket) leave(room, user.id, 'disconnected');
    });
  }

  return { attach, busy: (id: string) => reservations.has(id), count: () => groups.size };
}
