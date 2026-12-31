import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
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

test('two authenticated LAN sessions over HTTPS/WSS and targeted logout', { timeout: 20_000 }, async (t) => {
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

  const disconnect = once(first, 'disconnect');
  assert.equal((await call('DELETE', route, { token: android.data.token })).status, 204);
  await disconnect;
  assert.equal((await call('GET', route, { token: android.data.token })).status, 401);
  assert.equal((await call('GET', route, { token: iphone.data.token })).data.user.username, 'iphone-lan');
  assert.equal(second.connected, true);
});
