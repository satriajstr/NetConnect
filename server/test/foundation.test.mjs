import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { request } from 'node:https';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { io } from 'socket.io-client';
import { createNetConnect } from '../dist/server.js';
import { Store } from '../dist/store.js';

test('LAN chat delivers, deduplicates and restores messages for authenticated participants', { timeout: 20_000 }, async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'netconnect-integration-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  execFileSync(process.execPath, [
    fileURLToPath(new URL('../dist/setup-tls.js', import.meta.url)), '127.0.0.1',
  ], { cwd: root });
  const tls = (name) => readFileSync(join(root, 'data', 'tls', name));
  const store = new Store(':memory:');
  const { https, io: server } = createNetConnect(store, {
    cert: tls('server.pem'), key: tls('server-key.pem'),
  });
  t.after(async () => {
    await server.close();
    store.close();
  });
  https.listen(0, '127.0.0.1');
  await once(https, 'listening');
  const origin = `https://127.0.0.1:${https.address().port}`;
  const ca = tls('ca.pem');

  function call(method, path, { data, token } = {}) {
    return new Promise((resolve, reject) => {
      const body = data && JSON.stringify(data);
      const headers = {};
      if (body) {
        headers['Content-Type'] = 'application/json';
        headers['Content-Length'] = Buffer.byteLength(body);
      }
      if (token) headers.Authorization = `Bearer ${token}`;
      const req = request(new URL(path, origin), { method, headers, ca }, (res) => {
        let text = '';
        res.setEncoding('utf8');
        res.on('data', (chunk) => { text += chunk; });
        res.on('end', () => resolve({ status: res.statusCode, data: text ? JSON.parse(text) : null }));
      });
      req.on('error', reject);
      req.end(body);
    });
  }

  function client(token) {
    const socket = io(origin, { auth: { token }, ca, transports: ['websocket'], autoConnect: false, reconnection: false });
    t.after(() => socket.close());
    return socket;
  }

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
  assert.equal((await call('GET', secondHistory, androidSession)).status, 404);
  assert.equal((await call('GET', `${firstHistory}?after=0&before=1`, androidSession)).status, 400);

  const notified = once(second, 'chat:changed');
  const clientId = randomBytes(16).toString('base64url');
  const sent = await send(firstHistory, androidSession, 'Halo dari Android', clientId);
  assert.equal(sent.status, 201);
  assert.deepEqual((await notified)[0], { peerId: android.data.user.id });
  const duplicate = await send(firstHistory, androidSession, 'Halo dari Android', clientId);
  assert.equal(duplicate.status, 200);
  assert.equal(duplicate.data.message.id, sent.data.message.id);
  assert.equal((await send(firstHistory, androidSession, 'Isi berbeda', clientId)).status, 409);

  const reply = once(first, 'chat:changed');
  assert.equal((await send(secondHistory, iphoneSession, 'Halo dari iPhone')).status, 201);
  assert.deepEqual((await reply)[0], { peerId: iphone.data.user.id });

  const other = await call('POST', route, { data: { username: 'other-lan', password } });
  const unrelated = await call('GET', secondHistory, { token: other.data.token });
  assert.deepEqual(unrelated.data, { messages: [], hasMore: false });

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

  const disconnect = once(first, 'disconnect');
  assert.equal((await call('DELETE', route, { token: android.data.token })).status, 204);
  await disconnect;
  assert.equal((await call('GET', route, { token: android.data.token })).status, 401);
  assert.equal((await call('GET', route, { token: iphone.data.token })).data.user.username, 'iphone-lan');
  assert.equal(second.connected, true);
});
