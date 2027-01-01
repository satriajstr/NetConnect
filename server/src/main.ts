import { readFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { isIP } from 'node:net';
import { createNetConnect } from './server.js';
import { Store, tokenDigest } from './store.js';
import { recoveryDelivery } from './recovery-delivery.js';

const host = process.env.NETCONNECT_HOST ?? '127.0.0.1';
if (isIP(host) !== 4 || host === '0.0.0.0') throw new Error('NETCONNECT_HOST harus alamat IPv4 PC atau 127.0.0.1.');
const port = Number(process.env.NETCONNECT_PORT ?? '3443');
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('NETCONNECT_PORT tidak valid.');

const tls = {
  cert: readFileSync(process.env.NETCONNECT_TLS_CERT ?? 'data/tls/server.pem'),
  key: readFileSync(process.env.NETCONNECT_TLS_KEY ?? 'data/tls/server-key.pem'),
};
const store = new Store(process.env.NETCONNECT_DB ?? 'data/netconnect.sqlite');
const setupCode = store.hasAdmin() ? null : randomBytes(32).toString('base64url');
const { https, io, stopScheduler } = createNetConnect(store, tls, {
  delivery: recoveryDelivery(),
  bootstrap: setupCode ? {
    digest: tokenDigest(setupCode)!,
    lanOrigin: `https://${host}:${port}`,
    completed() {
      if (host === '127.0.0.1') return;
      https.close(() => listen(host));
      https.closeIdleConnections();
    },
  } : undefined,
});

function listen(address: string) {
  https.listen(port, address, () => {
    if (setupCode && !store.hasAdmin()) {
      console.log(`Setup admin di https://127.0.0.1:${port}/setup\nKode setup: ${setupCode}`);
    } else {
      console.log(`NetConnect aktif di https://${address}:${port}`);
    }
  });
}

listen(setupCode ? '127.0.0.1' : host);

function stop() {
  stopScheduler();
  void io.close(() => store.close());
}

process.once('SIGINT', stop);
process.once('SIGTERM', stop);
