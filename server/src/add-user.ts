import { randomBytes } from 'node:crypto';
import { Store } from './store.js';

const username = process.argv[2]?.trim().toLowerCase();
if (!username || process.argv.length !== 3) throw new Error('Pakai: npm run user:add -- <username>');

const password = randomBytes(18).toString('base64url');
const store = new Store(process.env.NETCONNECT_DB ?? 'data/netconnect.sqlite');
try {
  if (store.hasAdmin()) throw new Error('Tambahkan anggota melalui undangan di dashboard NetConnect.');
  const user = await store.addUser(username, password);
  console.log(`Akun: ${user.username}\nKata sandi awal: ${password}`);
} finally {
  store.close();
}
