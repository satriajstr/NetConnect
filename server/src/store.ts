import { argon2, createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export interface User {
  id: string;
  username: string;
}

export interface UserProfile extends User {
  displayName: string | null;
  avatarId: string | null;
}

interface ChatPeer extends UserProfile {
  lastMessage: { text: string; createdAt: number } | null;
}

export class AccountConflict extends Error {}

interface Account extends User {
  salt: Uint8Array;
  passwordHash: Uint8Array;
}

export interface Session {
  user: User;
  expiresAt: number;
}

export interface ChatMessage {
  id: number;
  senderId: string;
  recipientId: string;
  clientId: string;
  text: string;
  createdAt: number;
}

const messageColumns = `id, sender_id AS senderId, recipient_id AS recipientId,
  client_id AS clientId, text, created_at AS createdAt`;
const pageSize = 50;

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

export function normalizeContact(value: string): string | null {
  const contact = value.trim().toLowerCase();
  if (contact.length > 254) return null;
  if (/^[a-z0-9.!#$%&'*+\/=?^_`{|}~-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)+$/.test(contact)) {
    return contact;
  }
  const phone = contact.replace(/[\s()-]/g, '').replace(/^08/, '+628');
  return /^\+[1-9]\d{7,14}$/.test(phone) ? phone : null;
}

const profileColumns = `users.id, users.username, profiles.display_name AS displayName,
  profiles.avatar_id AS avatarId`;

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
      CREATE TABLE IF NOT EXISTS login_contacts (
        user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
        contact TEXT NOT NULL UNIQUE
      ) STRICT;
      CREATE TABLE IF NOT EXISTS profiles (
        user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
        display_name TEXT,
        avatar_id TEXT,
        avatar BLOB
      ) STRICT;
      CREATE INDEX IF NOT EXISTS sessions_expiry ON sessions(expires_at);
      CREATE TABLE IF NOT EXISTS messages (
        id INTEGER PRIMARY KEY,
        sender_id TEXT NOT NULL REFERENCES users(id),
        recipient_id TEXT NOT NULL REFERENCES users(id),
        client_id TEXT NOT NULL,
        text TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        CHECK (sender_id <> recipient_id),
        UNIQUE (sender_id, client_id)
      ) STRICT;
      CREATE INDEX IF NOT EXISTS messages_pair ON messages(sender_id, recipient_id, id);
    `);
  }

  async addUser(username: string, password: string, contact?: string): Promise<User> {
    if (!validUsername(username)) throw new Error('Username harus 3–32 karakter a-z, 0-9, titik, garis bawah, atau tanda hubung.');
    if (password.length < 12 || password.length > 128) {
      throw new Error('Panjang kata sandi harus 12–128 karakter.');
    }
    const user = { id: randomUUID(), username };
    const salt = randomBytes(16);
    const hash = await hashPassword(password, salt);
    this.db.exec('BEGIN IMMEDIATE');
    try {
      if (this.db.prepare('SELECT 1 FROM users WHERE username = ?').get(username)) {
        throw new AccountConflict('Username sudah digunakan.');
      }
      if (contact && this.db.prepare('SELECT 1 FROM login_contacts WHERE contact = ?').get(contact)) {
        throw new AccountConflict('Kontak sudah digunakan.');
      }
      this.db.prepare('INSERT INTO users (id, username, salt, password_hash) VALUES (?, ?, ?, ?)')
        .run(user.id, username, salt, hash);
      if (contact) {
        this.db.prepare('INSERT INTO login_contacts (user_id, contact) VALUES (?, ?)').run(user.id, contact);
      }
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
    return user;
  }

  async signIn(login: string, password: string): Promise<{ token: string; user: User } | null> {
    const account = this.db.prepare(`
      SELECT id, username, salt, password_hash AS passwordHash FROM users
      WHERE username = :login OR id = (SELECT user_id FROM login_contacts WHERE contact = :contact)
      ORDER BY (username = :login) DESC LIMIT 1
    `).get({ login, contact: normalizeContact(login) }) as Account | undefined;
    const candidate = await hashPassword(password, account?.salt ?? dummySalt);
    const matches = timingSafeEqual(candidate, account?.passwordHash ?? dummyHash);
    if (!account || !matches) return null;
    return this.createSession({ id: account.id, username: account.username });
  }

  createSession(user: User): { token: string; user: User } {
    const token = randomBytes(32).toString('base64url');
    const now = Date.now();
    this.db.prepare('DELETE FROM sessions WHERE expires_at <= ?').run(now);
    this.db.prepare(
      'INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)',
    ).run(tokenDigest(token), user.id, now + sessionLifetime);
    return { token, user };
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

  getProfile(userId: string): UserProfile | undefined {
    return this.db.prepare(`
      SELECT ${profileColumns} FROM users LEFT JOIN profiles ON profiles.user_id = users.id
      WHERE users.id = ?
    `).get(userId) as UserProfile | undefined;
  }

  saveProfile(userId: string, displayName: string | null, avatar?: Uint8Array | null): UserProfile {
    const avatarId = avatar ? randomUUID() : null;
    this.db.prepare(`
      INSERT INTO profiles (user_id, display_name, avatar_id, avatar)
      VALUES (:userId, :displayName, :avatarId, :avatar)
      ON CONFLICT (user_id) DO UPDATE SET
        display_name = excluded.display_name,
        avatar_id = CASE WHEN :replaceAvatar THEN excluded.avatar_id ELSE profiles.avatar_id END,
        avatar = CASE WHEN :replaceAvatar THEN excluded.avatar ELSE profiles.avatar END
    `).run({ userId, displayName, avatarId, avatar: avatar ?? null, replaceAvatar: avatar === undefined ? 0 : 1 });
    return this.getProfile(userId)!;
  }

  getAvatar(userId: string, avatarId: string): Uint8Array | undefined {
    const record = this.db.prepare('SELECT avatar FROM profiles WHERE user_id = ? AND avatar_id = ?')
      .get(userId, avatarId) as { avatar: Uint8Array } | undefined;
    return record?.avatar;
  }

  listPeers(userId: string): ChatPeer[] {
    const rows = this.db.prepare(`
      SELECT ${profileColumns}, latest.created_at AS createdAt,
        CASE WHEN length(latest.text) > 120 THEN substr(latest.text, 1, 120) || '…'
             ELSE latest.text END AS text
      FROM users
      LEFT JOIN profiles ON profiles.user_id = users.id
      LEFT JOIN messages AS latest ON latest.id = (
        SELECT MAX(id) FROM (
          SELECT MAX(id) AS id FROM messages WHERE sender_id = :userId AND recipient_id = users.id
          UNION ALL
          SELECT MAX(id) AS id FROM messages WHERE sender_id = users.id AND recipient_id = :userId
        )
      )
      WHERE users.id <> :userId
      ORDER BY users.username
    `).all({ userId }) as unknown as (UserProfile & { text: string | null; createdAt: number | null })[];
    return rows.map(({ text, createdAt, ...profile }) => ({
      ...profile,
      lastMessage: text !== null && createdAt !== null ? { text, createdAt } : null,
    }));
  }

  hasUser(userId: string): boolean {
    return this.db.prepare('SELECT 1 FROM users WHERE id = ?').get(userId) !== undefined;
  }

  listMessages(userId: string, peerId: string, cursor?: { id: number; direction: 'before' | 'after' }) {
    const ascending = cursor?.direction === 'after';
    const bound = cursor?.id ?? Number.MAX_SAFE_INTEGER;
    const rows = this.db.prepare(`
      SELECT ${messageColumns} FROM messages
      WHERE ((sender_id = ? AND recipient_id = ?) OR (sender_id = ? AND recipient_id = ?))
        AND id ${ascending ? '>' : '<'} ?
      ORDER BY id ${ascending ? 'ASC' : 'DESC'} LIMIT ?
    `).all(userId, peerId, peerId, userId, bound, pageSize + 1) as unknown as ChatMessage[];
    const messages = rows.slice(0, pageSize);
    return { messages: ascending ? messages : messages.reverse(), hasMore: rows.length > pageSize };
  }

  saveMessage(senderId: string, recipientId: string, clientId: string, text: string) {
    const inserted = this.db.prepare(`
      INSERT INTO messages (sender_id, recipient_id, client_id, text, created_at)
      VALUES (?, ?, ?, ?, ?)
      ON CONFLICT (sender_id, client_id) DO NOTHING
      RETURNING ${messageColumns}
    `).get(senderId, recipientId, clientId, text, Date.now()) as ChatMessage | undefined;
    if (inserted) return { message: inserted, created: true };

    const existing = this.db.prepare(`
      SELECT ${messageColumns} FROM messages WHERE sender_id = ? AND client_id = ?
    `).get(senderId, clientId) as ChatMessage | undefined;
    if (!existing || existing.recipientId !== recipientId || existing.text !== text) return null;
    return { message: existing, created: false };
  }

  close(): void {
    this.db.close();
  }
}
