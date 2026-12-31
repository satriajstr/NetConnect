import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { isIP } from 'node:net';
import { join, resolve } from 'node:path';

const host = process.argv[2];
if (!host || isIP(host) !== 4 || process.argv.length !== 3) {
  throw new Error('Pakai: npm run setup:tls -- <IPv4 LAN komputer>');
}
const directory = resolve('data/tls');
mkdirSync(directory, { recursive: true, mode: 0o700 });
const staging = mkdtempSync(join(directory, '.setup-'));
const gitOpenSSL = process.env.ProgramFiles
  ? join(process.env.ProgramFiles, 'Git', 'usr', 'bin', 'openssl.exe') : '';
const openssl = process.env.OPENSSL_BIN ?? (existsSync(gitOpenSSL) ? gitOpenSSL : 'openssl');
const rootCert = join(directory, 'ca.pem');
const rootKey = join(directory, 'ca-key.pem');

function run(args: string[]): void {
  execFileSync(openssl, args, { cwd: staging, stdio: ['ignore', 'ignore', 'pipe'] });
}

try {
  if (existsSync(rootCert) !== existsSync(rootKey)) {
    throw new Error('Pasangan sertifikat dan kunci CA tidak lengkap di data/tls.');
  }
  writeFileSync(join(staging, 'openssl.cnf'), `
[req]
distinguished_name = name
[name]
[root]
basicConstraints = critical,CA:TRUE,pathlen:0
keyUsage = critical,keyCertSign,cRLSign
subjectKeyIdentifier = hash
[server]
basicConstraints = critical,CA:FALSE
keyUsage = critical,digitalSignature,keyEncipherment
extendedKeyUsage = serverAuth
subjectAltName = IP:${host},IP:127.0.0.1,DNS:localhost,IP:10.0.2.2
`, { mode: 0o600 });

  if (!existsSync(rootCert)) {
    run(['req', '-x509', '-newkey', 'rsa:3072', '-noenc', '-sha256', '-days', '1825',
      '-config', 'openssl.cnf', '-extensions', 'root', '-subj', '/CN=NetConnect LAN CA',
      '-keyout', 'ca-key.pem', '-out', 'ca.pem']);
    renameSync(join(staging, 'ca-key.pem'), rootKey);
    renameSync(join(staging, 'ca.pem'), rootCert);
  }

  run(['req', '-new', '-newkey', 'rsa:2048', '-noenc', '-sha256', '-config', 'openssl.cnf',
    '-subj', `/CN=${host}`, '-keyout', 'server-key.pem', '-out', 'server.csr']);
  run(['x509', '-req', '-in', 'server.csr', '-CA', rootCert, '-CAkey', rootKey,
    '-set_serial', `0x${randomBytes(16).toString('hex')}`, '-days', '365', '-sha256',
    '-extfile', 'openssl.cnf', '-extensions', 'server', '-out', 'server.pem']);
  run(['x509', '-in', rootCert, '-outform', 'DER', '-out', 'ca.der']);

  for (const name of ['server-key.pem', 'server.pem']) {
    renameSync(join(staging, name), join(directory, name));
  }
  writeFileSync(join(directory, 'ca-base64.txt'), readFileSync(join(staging, 'ca.der')).toString('base64'));
  console.log(`Sertifikat untuk https://${host}:3443 tersedia di data/tls.`);
} finally {
  for (const name of ['openssl.cnf', 'ca-key.pem', 'ca.pem', 'server-key.pem', 'server.csr', 'server.pem', 'ca.der']) {
    rmSync(join(staging, name), { force: true });
  }
  rmSync(staging, { force: true, recursive: true });
}
