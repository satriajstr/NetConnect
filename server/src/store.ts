import { argon2, createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export interface User {
  id: string;
  username: string;
}

interface Account extends User {
  salt: Uint8Array;
  passwordHash: Uint8Array;
}

export interface Session {
  user: User;
  expiresAt: number;
}

const sessionLifetime = 7 * 24 * 60 * 60 * 1000;
const dummySalt = randomBytes(16);
const dummyHash = Buffer.alloc(32);

function hashPassword(password: string, salt: Uint8Array): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    argon2('argon2id', {
      message: Buffer.from(password),
      nonce: salt,
      memory: 19 * 1024,
      passes: 2,
      parallelism: 1,
      tagLength: 32,
    }, (error, hash) => error ? reject(error) : resolve(hash));
  });
}

export function tokenDigest(token: unknown): string | null {
  if (typeof token !== 'string' || !/^[a-zA-Z0-9_-]{43}$/.test(token)) return null;
  return createHash('sha256').update(token).digest('hex');
}

export function validUsername(username: string): boolean {
  return /^[a-z0-9][a-z0-9_.-]{2,31}$/.test(username);
}

export class Store {
  private readonly db: DatabaseSync;

  constructor(path: string) {
    if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    this.db = new DatabaseSync(path);
    this.db.exec(`
      PRAGMA foreign_keys = ON;
      PRAGMA busy_timeout = 3000;
      PRAGMA journal_mode = WAL;
      CREATE TABLE IF NOT EXISTS users (
        id TEXT PRIMARY KEY,
        username TEXT NOT NULL UNIQUE,
        salt BLOB NOT NULL,
        password_hash BLOB NOT NULL
      ) STRICT;
      CREATE TABLE IF NOT EXISTS sessions (
        token_hash TEXT PRIMARY KEY,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        expires_at INTEGER NOT NULL
      ) STRICT;
      CREATE INDEX IF NOT EXISTS sessions_expiry ON sessions(expires_at);
    `);
  }

  async addUser(username: string, password: string): Promise<User> {
    if (!validUsername(username)) throw new Error('Username harus 3–32 karakter a-z, 0-9, titik, garis bawah, atau tanda hubung.');
    if (password.length < 12 || password.length > 128) {
      throw new Error('Panjang kata sandi harus 12–128 karakter.');
    }
    if (this.db.prepare('SELECT 1 FROM users WHERE username = ?').get(username)) {
      throw new Error('Username sudah digunakan.');
    }
    const user = { id: randomUUID(), username };
    const salt = randomBytes(16);
    const hash = await hashPassword(password, salt);
    this.db.prepare(
      'INSERT INTO users (id, username, salt, password_hash) VALUES (?, ?, ?, ?)',
    ).run(user.id, username, salt, hash);
    return user;
  }

  async signIn(username: string, password: string): Promise<{ token: string; user: User } | null> {
    const account = this.db.prepare(
      'SELECT id, username, salt, password_hash AS passwordHash FROM users WHERE username = ?',
    ).get(username) as Account | undefined;
    const candidate = await hashPassword(password, account?.salt ?? dummySalt);
    const matches = timingSafeEqual(candidate, account?.passwordHash ?? dummyHash);
    if (!account || !matches) return null;

    const token = randomBytes(32).toString('base64url');
    const now = Date.now();
    this.db.prepare('DELETE FROM sessions WHERE expires_at <= ?').run(now);
    this.db.prepare(
      'INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)',
    ).run(tokenDigest(token), account.id, now + sessionLifetime);
    return { token, user: { id: account.id, username: account.username } };
  }

  getSession(digest: string): Session | null {
    const record = this.db.prepare(`
      SELECT users.id, users.username, sessions.expires_at AS expiresAt
      FROM sessions JOIN users ON users.id = sessions.user_id
      WHERE sessions.token_hash = ? AND sessions.expires_at > ?
    `).get(digest, Date.now()) as (User & { expiresAt: number }) | undefined;
    if (!record) return null;
    return { user: { id: record.id, username: record.username }, expiresAt: record.expiresAt };
  }

  revoke(digest: string): void {
    this.db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(digest);
  }

  close(): void {
    this.db.close();
  }
}
