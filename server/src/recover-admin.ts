import { randomBytes } from 'node:crypto';
import { Store, tokenDigest, validUsername } from './store.js';

const username = process.argv[2]?.trim().toLowerCase();
if (!username || process.argv.length !== 3 || !validUsername(username)) {
  throw new Error('Pakai: npm run admin:recover -- <username>');
}
const store = new Store(process.env.NETCONNECT_DB ?? 'data/netconnect.sqlite');
try {
  const admin = store.listMembers().find(user => user.username === username && user.role === 'admin' && user.disabled === 0);
  if (!admin || typeof admin.id !== 'string') throw new Error('Admin aktif tidak ditemukan.');
  const code = randomBytes(32).toString('base64url');
  store.storeCode(admin.id, 'manual', tokenDigest(code)!);
  console.log(`Kode pemulihan admin berlaku 10 menit: ${code}`);
} finally {
  store.close();
}
