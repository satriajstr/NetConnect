import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { request } from 'node:https';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { io } from 'socket.io-client';
import { createNetConnect } from '../dist/server.js';
import { Store, tokenDigest } from '../dist/store.js';

async function startServer(t, config) {
  const root = mkdtempSync(join(tmpdir(), 'netconnect-integration-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  execFileSync(process.execPath, [
    fileURLToPath(new URL('../dist/setup-tls.js', import.meta.url)), '127.0.0.1',
  ], { cwd: root });
  const tls = (name) => readFileSync(join(root, 'data', 'tls', name));
  const store = new Store(':memory:');
  const { https, io: server, flushScheduled, stopScheduler } = createNetConnect(store, {
    cert: tls('server.pem'), key: tls('server-key.pem'),
  }, config);
  t.after(async () => {
    stopScheduler();
    await server.close();
    store.close();
  });
  https.listen(0, '127.0.0.1');
  await once(https, 'listening');
  const origin = `https://127.0.0.1:${https.address().port}`;
  const ca = tls('ca.pem');

  function call(method, path, { data, token, browser, cookie, externalOrigin } = {}) {
    return new Promise((resolve, reject) => {
      const body = data && JSON.stringify(data);
      const headers = {};
      if (body) {
        headers['Content-Type'] = 'application/json';
        headers['Content-Length'] = Buffer.byteLength(body);
      }
      if (token) headers.Authorization = `Bearer ${token}`;
      if (browser) headers['X-NetConnect-Client'] = 'web';
      if (browser || cookie || externalOrigin) headers.Origin = externalOrigin ?? origin;
      if (cookie) headers.Cookie = cookie;
      const req = request(new URL(path, origin), { method, headers, ca }, (res) => {
        let text = '';
        res.setEncoding('utf8');
        res.on('data', (chunk) => { text += chunk; });
        res.on('end', () => resolve({ status: res.statusCode, headers: res.headers,
          data: text && res.headers['content-type']?.includes('application/json') ? JSON.parse(text) : text || null }));
      });
      req.on('error', reject);
      req.end(body);
    });
  }

  function client(token, calls = false, cookie, groups = false) {
    const extraHeaders = cookie ? { Origin: origin, Cookie: cookie } : undefined;
    const socket = io(origin, { auth: { token, calls, groups }, extraHeaders, ca, transports: ['websocket'], autoConnect: false, reconnection: false });
    t.after(() => socket.close());
    return socket;
  }

  return { store, call, client, flushScheduled };
}

test('LAN chat delivers, deduplicates and restores messages for authenticated participants', { timeout: 20_000 }, async (t) => {
  const { store, call, client } = await startServer(t);
  const route = '/api/v1/session';
  const password = 'test-password-for-fixture-only';
  await store.addUser('android-lan', password);
  await store.addUser('iphone-lan', password);
  await store.addUser('other-lan', password);
  const health = await call('GET', '/api/v1/health');
  assert.equal(health.data.service, 'NetConnect');
  assert.equal((await call('GET', route)).status, 401);
  assert.equal((await call('POST', route, { data: { username: 'iphone-lan', password: 'wrong' } })).status, 401);
  const android = await call('POST', route, { data: { username: 'android-lan', password } });
  const iphone = await call('POST', route, { data: { username: 'iphone-lan', password } });
  assert.equal(android.status, 200);
  assert.equal(iphone.status, 200);
  assert.notEqual(android.data.user.id, iphone.data.user.id);
  const first = client(android.data.token);
  const second = client(iphone.data.token);
  await Promise.all([once(first, 'connect'), once(second, 'connect'), first.connect(), second.connect()]);

  const anonymous = client(undefined);
  const rejection = once(anonymous, 'connect_error');
  anonymous.connect();
  assert.equal((await rejection)[0].data.code, 'SESSION_EXPIRED');

  const peers = '/api/v1/chat/peers';
  const messages = (user) => `/api/v1/chat/with/${user.id}/messages`;
  const firstHistory = messages(iphone.data.user);
  const secondHistory = messages(android.data.user);
  const send = (path, session, text, clientId = randomBytes(16).toString('base64url')) =>
    call('POST', path, { data: { clientId, text }, token: session.token });
  const androidSession = { token: android.data.token };
  const iphoneSession = { token: iphone.data.token };

  assert.equal((await call('GET', peers)).status, 401);
  const found = await call('GET', peers, androidSession);
  assert.deepEqual(found.data.peers.map(({ username }) => username), ['iphone-lan', 'other-lan']);
  assert.ok(found.data.peers.every((peer) => peer.lastMessage === null));
  assert.equal((await call('GET', secondHistory, androidSession)).status, 404);
  assert.equal((await call('GET', `${firstHistory}?after=0&before=1`, androidSession)).status, 400);

  const notified = once(second, 'chat:changed');
  const clientId = randomBytes(16).toString('base64url');
  const sent = await send(firstHistory, androidSession, 'Halo dari Android', clientId);
  assert.equal(sent.status, 201);
  assert.deepEqual((await notified)[0], { peerId: android.data.user.id });
  const firstPreview = (await call('GET', peers, androidSession)).data.peers[0].lastMessage;
  assert.deepEqual(firstPreview, { text: sent.data.message.text, createdAt: sent.data.message.createdAt });
  const unread = async session => (await call('GET', peers, session)).data.peers.find(peer => peer.lastMessage)?.unreadCount;
  assert.equal(await unread(androidSession), 0);
  assert.equal(await unread(iphoneSession), 1);
  const read = (path, session) => call('PUT', path.replace('/messages', '/read'), { ...session, data: { lastId: sent.data.message.id } });
  assert.equal((await read(firstHistory, androidSession)).status, 204);
  assert.equal(await unread(iphoneSession), 1);
  assert.equal((await read(secondHistory, iphoneSession)).status, 204);
  assert.equal(await unread(iphoneSession), 0);
  const duplicate = await send(firstHistory, androidSession, 'Halo dari Android', clientId);
  assert.equal(duplicate.status, 200);
  assert.equal(duplicate.data.message.id, sent.data.message.id);
  assert.equal((await send(firstHistory, androidSession, 'Isi berbeda', clientId)).status, 409);

  const reply = once(first, 'chat:changed');
  const replied = await send(secondHistory, iphoneSession, 'Halo dari iPhone');
  assert.equal(replied.status, 201);
  assert.deepEqual((await reply)[0], { peerId: iphone.data.user.id });
  for (const [viewer, peerId] of [[androidSession, iphone.data.user.id], [iphoneSession, android.data.user.id]]) {
    const latest = (await call('GET', peers, viewer)).data.peers.find(({ id }) => id === peerId).lastMessage;
    assert.deepEqual(latest, { text: replied.data.message.text, createdAt: replied.data.message.createdAt });
  }

  const other = await call('POST', route, { data: { username: 'other-lan', password } });
  const unrelated = await call('GET', secondHistory, { token: other.data.token });
  assert.deepEqual(unrelated.data, { messages: [], hasMore: false });
  assert.ok((await call('GET', peers, { token: other.data.token })).data.peers.every((peer) => peer.lastMessage === null));

  second.disconnect();
  for (let index = 0; index < 52; index++) {
    assert.equal((await send(firstHistory, androidSession, `Pesan offline ${index}`)).status, 201);
  }
  const reconnected = once(second, 'connect');
  second.connect();
  await reconnected;
  const latest = await call('GET', secondHistory, iphoneSession);
  assert.equal(latest.data.messages.length, 50);
  assert.equal(latest.data.hasMore, true);
  const older = await call('GET', `${secondHistory}?before=${latest.data.messages[0].id}`, iphoneSession);
  assert.equal(older.data.hasMore, false);
  assert.deepEqual(older.data.messages.map(({ text }) => text), [
    'Halo dari Android', 'Halo dari iPhone', 'Pesan offline 0', 'Pesan offline 1',
  ]);
  const missed = await call('GET', `${secondHistory}?after=${sent.data.message.id}`, iphoneSession);
  assert.equal(missed.data.hasMore, true);
  const tail = await call('GET', `${secondHistory}?after=${missed.data.messages.at(-1).id}`, iphoneSession);
  assert.equal(tail.data.hasMore, false);
  assert.equal(tail.data.messages.length, 3);
  assert.equal(tail.data.messages.at(-1).text, 'Pesan offline 51');
  const long = 'A'.repeat(150);
  assert.equal((await send(firstHistory, androidSession, long)).status, 201);
  assert.equal((await call('GET', peers, androidSession)).data.peers[0].lastMessage.text, `${long.slice(0, 120)}…`);

  const disconnect = once(first, 'disconnect');
  assert.equal((await call('DELETE', route, { token: android.data.token })).status, 204);
  await disconnect;
  assert.equal((await call('GET', route, { token: android.data.token })).status, 401);
  assert.equal((await call('GET', route, { token: iphone.data.token })).data.user.username, 'iphone-lan');
  assert.equal(second.connected, true);
});

test('three group call participants can exchange isolated pair signaling and continue after the host leaves', { timeout: 20_000 }, async t => {
  const { store, client } = await startServer(t);
  const password = 'test-password-for-fixture-only';
  const accounts = [];
  for (const name of ['group-host', 'group-guest-one', 'group-guest-two', 'group-outsider']) {
    await store.addUser(name, password);
    const { token, user } = await store.signIn(name, password);
    const socket = client(token, true, undefined, true);
    const connected = once(socket, 'connect');
    socket.connect();
    await connected;
    const events = [];
    socket.on('group:event', event => events.push(event));
    accounts.push({ user, socket, events });
  }
  const [host, first, second, outsider] = accounts;
  const id = randomBytes(16).toString('base64url');
  const send = (from, type, data = {}) => from.socket.timeout(2000).emitWithAck('group:command', { id, type, ...data });
  const event = async (account, predicate) => {
    const existing = account.events.find(predicate);
    if (existing) return existing;
    for (;;) {
      const [received] = await once(account.socket, 'group:event');
      if (predicate(received)) return received;
    }
  };

  assert.deepEqual(await send(host, 'invite', { mode: 'video', peerIds: [first.user.id, second.user.id] }), { ok: true });
  assert.equal((await event(first, value => value.type === 'incoming')).peer.id, host.user.id);
  assert.equal((await event(second, value => value.type === 'incoming')).mode, 'video');
  assert.deepEqual(await send(outsider, 'accept'), { ok: false, code: 'STALE' });
  assert.deepEqual(await outsider.socket.timeout(2000).emitWithAck('call:command', {
    id, type: 'invite', peerId: first.user.id, mode: 'voice',
  }), { ok: false, code: 'BUSY' });
  assert.deepEqual(await send(first, 'accept'), { ok: true });
  assert.equal((await event(first, value => value.type === 'peer')).offer, true);
  assert.deepEqual(await send(second, 'accept'), { ok: true });
  assert.equal((await event(first, value => value.type === 'peer' && value.peer.id === second.user.id)).offer, false);
  const sdp = 'v=0\r\n';
  assert.deepEqual(await send(first, 'offer', { peerId: second.user.id, sdp }), { ok: false, code: 'INVALID_STATE' });
  assert.deepEqual(await send(second, 'offer', { peerId: outsider.user.id, sdp }), { ok: false, code: 'STALE' });
  assert.deepEqual(await send(second, 'offer', { peerId: first.user.id, sdp }), { ok: true });
  assert.equal((await event(first, value => value.type === 'offer')).peerId, second.user.id);
  assert.deepEqual(await send(first, 'answer', { peerId: second.user.id, sdp }), { ok: true });
  assert.equal((await event(second, value => value.type === 'answer')).sdp, sdp);
  assert.deepEqual(await send(host, 'end'), { ok: true });
  assert.equal((await event(second, value => value.type === 'left')).peerId, host.user.id);
  assert.deepEqual(await send(first, 'ice', { peerId: second.user.id, candidate: 'candidate:1 1 udp 1 192.168.1.12 45000 typ host', sdpMid: '0', sdpMLineIndex: 0 }), { ok: true });
  assert.equal((await event(second, value => value.type === 'ice')).peerId, first.user.id);
  assert.deepEqual(await send(first, 'end'), { ok: true });
  assert.equal((await event(second, value => value.type === 'ended')).reason, 'ended');
  assert.equal(outsider.events.length, 0);
});

test('call signaling routes between authenticated web and mobile peers and releases a disconnected call', { timeout: 20_000 }, async (t) => {
  const { store, client, call } = await startServer(t);
  const password = 'test-password-for-fixture-only';
  const sockets = [];
  for (const name of ['android-lan', 'iphone-lan', 'other-lan']) {
    if (name === 'android-lan') await store.addUser(name, password, 'owner@example.test', { kind: 'setup' });
    else await store.addUser(name, password);
    const signedIn = await call('POST', '/api/v1/session', { browser: name === 'android-lan', data: { login: name, password } });
    const { user, token } = signedIn.data;
    const cookie = signedIn.headers['set-cookie']?.[0].split(';')[0];
    const socket = client(token, true, cookie);
    sockets.push({ socket, user, token });
  }
  const [android, iphone, other] = sockets;
  const legacy = client(iphone.token);
  async function connect(socket) {
    const connected = once(socket, 'connect');
    socket.connect();
    await connected;
  }
  const command = (side, id, type, data) => side.socket.timeout(1500).emitWithAck('call:command', { ...data, id, type });
  const receive = async (side) => (await once(side.socket, 'call:event'))[0];
  const ok = { ok: true };
  const id = randomBytes(16).toString('base64url');
  const invite = (side, target, callId, mode) => command(side, callId, 'invite', { peerId: target.user.id, mode });
  await Promise.all([connect(android.socket), connect(other.socket), connect(legacy)]);
  assert.deepEqual(await invite(android, iphone, id, 'video'), { ok: false, code: 'UNAVAILABLE' });
  await connect(iphone.socket);

  const incoming = receive(iphone);
  assert.deepEqual(await invite(android, iphone, id, 'video'), ok);
  assert.deepEqual(await incoming, { id, type: 'incoming', mode: 'video', peer: { id: android.user.id, username: android.user.username, displayName: null, avatarId: null } });
  assert.deepEqual(await invite(other, iphone, id, 'voice'), { ok: false, code: 'BUSY' });
  assert.deepEqual(await command(other, id, 'end'), { ok: false, code: 'STALE' });
  assert.deepEqual(await command(android, id, 'offer', { sdp: 'v=0\r\n' }), { ok: false, code: 'INVALID_STATE' });

  const accepted = receive(android);
  assert.deepEqual(await command(iphone, id, 'accept'), ok);
  assert.deepEqual(await accepted, { id, type: 'accepted' });
  const sdp = 'v=0\r\n';
  const offer = receive(iphone);
  assert.deepEqual(await command(android, id, 'offer', { sdp }), ok);
  assert.deepEqual(await offer, { id, type: 'offer', sdp });
  const ice = {
    candidate: 'candidate:1 1 udp 2122260223 192.168.1.12 41000 typ host',
    sdpMid: '0', sdpMLineIndex: 0,
  };
  const firstIce = receive(iphone);
  assert.deepEqual(await command(android, id, 'ice', ice), ok);
  assert.deepEqual(await firstIce, { id, type: 'ice', ...ice });
  const answer = receive(android);
  assert.deepEqual(await command(iphone, id, 'answer', { sdp }), ok);
  assert.deepEqual(await answer, { id, type: 'answer', sdp });
  const secondIce = receive(android);
  assert.deepEqual(await command(iphone, id, 'ice', ice), ok);
  assert.deepEqual(await secondIce, { id, type: 'ice', ...ice });

  const ended = receive(android);
  iphone.socket.disconnect();
  assert.deepEqual(await ended, { id, type: 'ended', reason: 'disconnected' });
  await connect(iphone.socket);
  const reverseId = randomBytes(16).toString('base64url');
  const reverseInvite = receive(android);
  assert.deepEqual(await invite(iphone, android, reverseId, 'voice'), ok);
  assert.deepEqual(await reverseInvite, { id: reverseId, type: 'incoming', mode: 'voice', peer: { id: iphone.user.id, username: iphone.user.username, displayName: null, avatarId: null } });
  const declined = receive(iphone);
  assert.deepEqual(await command(android, reverseId, 'end'), ok);
  assert.deepEqual(await declined, { id: reverseId, type: 'ended', reason: 'declined' });
});

test('technical dashboard and staged listener changes are restricted to admins', { timeout: 20_000 }, async (t) => {
  const internet = { checkedAt: Date.now(), reachable: true, latencyMs: 28, downloadMbps: 35, uploadMbps: 12 };
  let releaseTest;
  let testStarted;
  const started = new Promise(resolve => { testStarted = resolve; });
  const { store, call } = await startServer(t, {
    internetTest: () => new Promise(resolve => { releaseTest = () => resolve(internet); testStarted(); }),
  });
  const password = 'test-password-for-fixture-only';
  await store.addUser('owner-lan', password, 'owner@example.test', { kind: 'setup' });
  await store.addUser('member-lan', password, 'member@example.test');
  const session = '/api/v1/session';
  const signIn = login => call('POST', session, { browser: true, data: { login, password } });
  const cookie = response => response.headers['set-cookie'][0].split(';')[0];
  const admin = { browser: true, cookie: cookie(await signIn('owner-lan')) };
  const member = { browser: true, cookie: cookie(await signIn('member-lan')) };
  const route = '/api/v1/admin/server';
  const stats = '/api/v1/admin/statistics';
  assert.equal((await call('GET', stats, member)).status, 403);
  assert.deepEqual((await call('GET', stats, admin)).data, { total: 2, admins: 1, active: 2, disabled: 0, online: 0 });
  assert.equal((await call('GET', route)).status, 401);
  assert.equal((await call('GET', route, member)).status, 403);
  assert.equal((await call('PUT', `${route}/port`, { ...member, data: { port: 8443 } })).status, 403);
  assert.equal((await call('POST', `${route}/internet-test`, member)).status, 403);
  assert.equal((await call('PUT', `${route}/port`, { ...admin, externalOrigin: 'https://example.test', data: { port: 8443 } })).data.code, 'ORIGIN_DENIED');
  const initial = (await call('GET', route, admin)).data;
  assert.ok(initial.memoryTotalBytes > initial.memoryUsedBytes);
  assert.ok(initial.databaseMs >= 0);
  assert.equal(initial.internet, null);
  assert.equal(initial.listener.address, '127.0.0.1');
  assert.equal(initial.listener.restartRequired, false);
  assert.ok(initial.recent.every(sample => initial.checkedAt - sample.at <= 5000));

  const save = port => call('PUT', `${route}/port`, { ...admin, data: { port } });
  assert.equal((await save(65536)).data.code, 'INVALID_PORT');
  assert.equal((await save(6667)).data.code, 'BROWSER_BLOCKED_PORT');
  const listener = createServer().listen(0, '127.0.0.1');
  t.after(() => listener.close());
  await once(listener, 'listening');
  const newPort = listener.address().port;
  assert.equal((await save(newPort)).data.code, 'PORT_UNAVAILABLE');
  await new Promise(resolve => listener.close(resolve));
  const pending = (await save(newPort)).data;
  assert.equal(pending.port, initial.listener.port);
  assert.equal(pending.savedPort, newPort);
  assert.equal(pending.restartRequired, true);
  assert.equal(store.getServerPort(), newPort);
  assert.equal((await save(initial.listener.port)).data.restartRequired, false);

  const measure = () => call('POST', `${route}/internet-test`, admin);
  const active = measure();
  await started;
  try { assert.equal((await measure()).data.code, 'INTERNET_TEST_RUNNING'); }
  finally { releaseTest(); }
  assert.deepEqual((await active).data.internet, internet);
  assert.deepEqual((await measure()).data.internet, internet);
  assert.deepEqual((await call('GET', route, admin)).data.internet, internet);
});

test('LAN registration accepts one private contact and profiles can be edited only by their owner', { timeout: 20_000 }, async (t) => {
  const setupCode = randomBytes(32).toString('base64url');
  const { call, client } = await startServer(t, { bootstrap: {
    digest: tokenDigest(setupCode), lanOrigin: 'https://192.168.1.21:3443', completed() {},
  } });
  const password = 'test-password-for-fixture-only';
  const signIn = (login) => call('POST', '/api/v1/session', { data: { login, password } });
  const admin = { username: 'admin-lan', contact: 'admin@example.test', password, code: setupCode };
  assert.equal((await call('GET', '/setup')).status, 200);
  assert.equal((await call('GET', '/api/v1/health')).data.setupRequired, true);
  assert.equal((await signIn(admin.username)).status, 503);
  const setupRace = await Promise.all([call('POST', '/api/v1/setup', { data: admin }), call('POST', '/api/v1/setup', { data: admin })]);
  assert.equal(setupRace.filter(result => result.status === 201).length, 1);
  assert.equal((await call('GET', '/setup')).status, 404);
  const auth = await call('POST', '/api/v1/session', { browser: true, data: { login: admin.username, password } });
  assert.equal(auth.data.user.role, 'admin');
  assert.equal(auth.data.token, undefined);
  const cookie = auth.headers['set-cookie'][0].split(';')[0];
  assert.match(auth.headers['set-cookie'][0], /HttpOnly/);
  assert.match(auth.headers['set-cookie'][0], /Secure/);
  assert.match(auth.headers['set-cookie'][0], /SameSite=Strict/);
  assert.equal((await call('GET', '/admin', { cookie })).status, 200);
  assert.equal((await call('POST', '/api/v1/admin/invites', { cookie, externalOrigin: 'https://invalid.example' })).status, 403);
  const invite = async () => (await call('POST', '/api/v1/admin/invites', { cookie })).data.invite;
  const register = async (username, contact, code) => call('POST', '/api/v1/register', {
    data: { username, contact, password, inviteCode: code ?? (await invite()).code, role: 'admin' },
  });
  assert.equal((await call('POST', '/api/v1/register', { data: { username: 'android-lan', contact: 'android@example.test', password } })).status, 403);
  const firstInvite = await invite();
  const email = await register('android-lan', 'Android@Example.test', firstInvite.code);
  assert.equal((await register('second-attempt', 'second@example.test', firstInvite.code)).status, 403);
  const phone = await register('iphone-lan', '0812 3456 7890');
  assert.equal(email.status, 201);
  assert.equal(phone.status, 201);
  assert.equal(phone.data.user.role, 'member');
  assert.equal((await call('GET', '/api/v1/admin/members', { token: phone.data.token })).status, 403);
  assert.equal((await call('POST', '/api/v1/admin/invites', { token: phone.data.token })).status, 403);
  assert.equal((await register('taken', 'android@example.test')).status, 409);
  assert.equal((await register('phone-taken', '+6281234567890')).status, 409);
  assert.equal((await register('invalid', ['a@example.test', '+6281234567890'])).status, 400);
  assert.equal((await signIn('ANDROID@example.test')).data.user.id, email.data.user.id);
  assert.equal((await signIn('+62 812 3456 7890')).data.user.id, phone.data.user.id);
  assert.equal((await signIn('iphone-lan')).data.user.id, phone.data.user.id);

  const first = { token: email.data.token };
  const second = { token: phone.data.token };
  const profilePath = '/api/v1/profile';
  assert.equal((await call('GET', profilePath)).status, 401);
  assert.equal((await call('PATCH', profilePath, { data: { displayName: 'Android' } })).status, 401);
  assert.equal((await call('PATCH', profilePath, { ...first, data: { displayName: 'Android', avatar: 'invalid' } })).status, 400);

  const observer = client(phone.data.token);
  const connected = once(observer, 'connect');
  observer.connect();
  await connected;
  const changed = once(observer, 'profile:changed');
  const avatar = 'iVBORw0KGgoAAAANSUhEUgAAAGAAAABgCAYAAADimHc4AAAAAXNSR0IArs4c6QAAAARnQU1BAACxjwv8YQUAAAAJcEhZcwAADsMAAA7DAcdvqGQAAAA7SURBVHhe7cExAQAAAMKg9U9tCF+gAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAACA1wCQYAABgLzqWAAAAABJRU5ErkJggg==';
  const updated = await call('PATCH', profilePath, { ...first, data: { displayName: 'Android LAN', avatar } });
  assert.equal(updated.status, 200);
  const profile = updated.data.profile;
  assert.equal(profile.displayName, 'Android LAN');
  assert.deepEqual((await changed)[0], { userId: email.data.user.id });
  assert.deepEqual((await call('GET', profilePath, first)).data.profile, profile);
  const peers = (await call('GET', '/api/v1/chat/peers', second)).data.peers;
  assert.deepEqual(peers.find(peer => peer.id === profile.id), { ...profile, lastMessage: null, unreadCount: 0 });
  assert.ok(peers.every(peer => peer.role === undefined && peer.contact === undefined));

  const avatarPath = `${profilePath}/avatars/${profile.id}/${profile.avatarId}`;
  assert.equal((await call('GET', avatarPath)).status, 401);
  assert.equal((await call('GET', avatarPath, second)).data.avatar, avatar);
  const renamed = await call('PATCH', profilePath, { ...first, data: { displayName: 'Android Baru' } });
  assert.equal(renamed.data.profile.avatarId, profile.avatarId);
  await call('PATCH', profilePath, { ...second, data: { id: profile.id, displayName: 'iPhone LAN' } });
  assert.equal((await call('GET', profilePath, first)).data.profile.displayName, 'Android Baru');
  const cleared = await call('PATCH', profilePath, { ...first, data: { displayName: null, avatar: null } });
  assert.equal(cleared.data.profile.avatarId, null);
  assert.equal((await call('GET', avatarPath, second)).status, 404);
});

test('work hours schedule messages and reset or deactivation revokes existing access', { timeout: 20_000 }, async (t) => {
  let time = Date.parse('2027-01-04T00:30:00Z');
  const delivered = [];
  const { store, call, client, flushScheduled } = await startServer(t, {
    now: () => time, delivery: { available: () => true, async send(contact, code) { delivered.push({ contact, code }); } },
  });
  const password = 'test-password-for-fixture-only';
  const owner = await store.addUser('owner-lan', password, 'owner@example.test', { kind: 'setup' });
  const member = await store.addUser('member-lan', password, 'member@example.test');
  const admin = store.createSession(owner);
  const session = store.createSession(member);
  const authenticated = { token: session.token };
  const manage = { token: admin.token };
  const hours = { enabled: true, timezone: 'Asia/Jakarta', days: [1], start: '08:00', end: '17:00' };
  assert.equal((await call('PUT', '/api/v1/admin/hours', { ...authenticated, data: hours })).status, 403);
  assert.equal((await call('PUT', '/api/v1/admin/hours', { ...manage, data: hours })).status, 200);
  const base = `/api/v1/chat/with/${owner.id}`;
  const message = { clientId: randomBytes(16).toString('base64url'), text: 'Tes jadwal' };
  assert.equal((await call('POST', `${base}/messages`, { ...authenticated, data: message })).data.code, 'OFFICE_CLOSED');
  const queued = await call('POST', `${base}/messages`, { ...authenticated, data: { ...message, schedule: true } });
  assert.equal(queued.status, 202);
  assert.equal(queued.data.scheduled.dueAt, Date.parse('2027-01-04T01:00:00Z'));
  const cancelId = randomBytes(16).toString('base64url');
  assert.equal((await call('POST', `${base}/messages`, { ...authenticated, data: { ...message, clientId: cancelId, schedule: true } })).status, 202);
  assert.equal((await call('DELETE', `${base}/scheduled/${cancelId}`, authenticated)).status, 204);
  assert.deepEqual((await call('GET', `/api/v1/chat/with/${member.id}/scheduled`, manage)).data.items, []);
  flushScheduled();
  assert.equal((await call('GET', `${base}/messages`, authenticated)).data.messages.length, 0);
  time = queued.data.scheduled.dueAt;
  flushScheduled();
  flushScheduled();
  assert.equal((await call('GET', `${base}/messages`, authenticated)).data.messages.length, 1);
  assert.deepEqual((await call('GET', `${base}/scheduled`, authenticated)).data.items, []);

  const recovery = '/api/v1/recovery';
  const login = 'member-lan';
  await call('POST', `${recovery}/request`, { data: { login } });
  assert.equal(delivered.length, 0);
  assert.equal((await call('POST', '/api/v1/contact/verify/request', {
    ...authenticated, data: { contact: 'member@example.test', password },
  })).status, 202);
  assert.equal((await call('POST', '/api/v1/contact/verify', { ...authenticated, data: { code: delivered.at(-1).code } })).status, 204);
  assert.equal((await call('POST', `${recovery}/request`, { data: { login } })).status, 202);
  const socket = client(session.token);
  const connected = once(socket, 'connect');
  socket.connect();
  await connected;
  const disconnected = once(socket, 'disconnect');
  const code = delivered.at(-1).code;
  const newPassword = 'changed-after-otp-2027';
  const reset = () => call('POST', `${recovery}/reset`, { data: { login, code, password: newPassword } });
  assert.equal((await reset()).status, 204);
  await disconnected;
  assert.equal((await reset()).status, 400);
  assert.equal((await call('GET', '/api/v1/session', authenticated)).status, 401);
  const wrong = await call('POST', '/api/v1/session', { data: { login, password } });
  const missing = await call('POST', '/api/v1/session', { data: { login: 'absent-lan', password } });
  assert.equal(wrong.status, 401);
  assert.deepEqual(wrong.data, missing.data);
  const signedIn = await call('POST', '/api/v1/session', { data: { login, password: newPassword } });
  assert.equal(signedIn.status, 200);
  assert.equal((await call('PATCH', `/api/v1/admin/members/${owner.id}`, { ...manage, data: { disabled: true } })).status, 404);
  assert.equal((await call('PATCH', `/api/v1/admin/members/${member.id}`, { ...manage, data: { disabled: true } })).status, 204);
  assert.equal((await call('GET', '/api/v1/session', { token: signedIn.data.token })).status, 401);
  assert.equal((await call('POST', '/api/v1/session', { data: { login, password: newPassword } })).status, 401);
});
