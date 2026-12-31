import { readFileSync } from 'node:fs';
import { createNetConnect } from './server.js';
import { Store } from './store.js';

const host = process.env.NETCONNECT_HOST ?? '127.0.0.1';
const port = Number(process.env.NETCONNECT_PORT ?? '3443');
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('NETCONNECT_PORT tidak valid.');

const tls = {
  cert: readFileSync(process.env.NETCONNECT_TLS_CERT ?? 'data/tls/server.pem'),
  key: readFileSync(process.env.NETCONNECT_TLS_KEY ?? 'data/tls/server-key.pem'),
};
const store = new Store(process.env.NETCONNECT_DB ?? 'data/netconnect.sqlite');
const { https, io } = createNetConnect(store, tls);
https.listen(port, host, () => console.log(`NetConnect aktif di https://${host}:${port}`));

function stop() {
  void io.close(() => store.close());
}

process.once('SIGINT', stop);
process.once('SIGTERM', stop);
