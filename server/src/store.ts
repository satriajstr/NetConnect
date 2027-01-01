import { argon2, createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { defaultHours, type OfficeHours } from './office-hours.js';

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
  unreadCount: number;
}

export class AccountConflict extends Error {}
export class EnrollmentClosed extends Error {}

export type Principal = User & { role: 'admin' | 'member' };
type Enrollment = { kind: 'setup' } | { kind: 'invite'; digest: string };
export type CodePurpose = 'verify' | 'reset' | 'manual';

interface Account extends Principal {
  salt: Uint8Array;
  passwordHash: Uint8Array;
}

export interface Session {
  user: Principal;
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
const pendingColumns = `sender_id AS senderId, recipient_id AS recipientId,
  client_id AS clientId, text, due_at AS dueAt`;
export type PendingMessage = Omit<ChatMessage, 'id' | 'createdAt'> & { dueAt: number };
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
        password_hash BLOB NOT NULL,
        role TEXT NOT NULL DEFAULT 'member' CHECK (role IN ('admin', 'member')),
        disabled INTEGER NOT NULL DEFAULT 0 CHECK (disabled IN (0, 1))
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
      CREATE TABLE IF NOT EXISTS invites (
        id TEXT PRIMARY KEY,
        token_hash TEXT NOT NULL UNIQUE,
        created_by TEXT NOT NULL REFERENCES users(id),
        created_at INTEGER NOT NULL,
        expires_at INTEGER NOT NULL,
        used_by TEXT REFERENCES users(id),
        revoked_at INTEGER
      ) STRICT;
      CREATE TABLE IF NOT EXISTS office_settings (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        hours TEXT NOT NULL
      ) STRICT;
      CREATE TABLE IF NOT EXISTS listener_settings (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        port INTEGER NOT NULL CHECK (port BETWEEN 1024 AND 65535)
      ) STRICT;
      CREATE TABLE IF NOT EXISTS verified_contacts (
        user_id TEXT PRIMARY KEY REFERENCES login_contacts(user_id) ON DELETE CASCADE
      ) STRICT;
      CREATE TABLE IF NOT EXISTS account_codes (
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        purpose TEXT NOT NULL,
        digest TEXT NOT NULL,
        expires_at INTEGER NOT NULL,
        contact TEXT,
        attempts INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (user_id, purpose)
      ) STRICT;
      CREATE TABLE IF NOT EXISTS pending_messages (
        sender_id TEXT NOT NULL REFERENCES users(id),
        recipient_id TEXT NOT NULL REFERENCES users(id),
        client_id TEXT NOT NULL,
        text TEXT NOT NULL,
        due_at INTEGER NOT NULL,
        PRIMARY KEY (sender_id, client_id),
        CHECK (sender_id <> recipient_id)
      ) STRICT;
      CREATE INDEX IF NOT EXISTS pending_due ON pending_messages(due_at);
    `);
    this.db.exec('BEGIN IMMEDIATE');
    try {
      if (!this.db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'read_positions'").get()) {
        this.db.exec(`
          CREATE TABLE read_positions (
            user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            peer_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            last_id INTEGER NOT NULL,
            PRIMARY KEY (user_id, peer_id)
          ) STRICT;
          INSERT INTO read_positions SELECT recipient_id, sender_id, MAX(id) FROM messages GROUP BY recipient_id, sender_id;
        `);
      }
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
    const columns = this.db.prepare('PRAGMA table_info(users)').all();
    if (!columns.some(column => column.name === 'role')) {
      this.db.exec("ALTER TABLE users ADD COLUMN role TEXT NOT NULL DEFAULT 'member' CHECK (role IN ('admin', 'member'))");
    }
    if (!columns.some(column => column.name === 'disabled')) {
      this.db.exec('ALTER TABLE users ADD COLUMN disabled INTEGER NOT NULL DEFAULT 0 CHECK (disabled IN (0, 1))');
    }
    if (!this.db.prepare('PRAGMA table_info(account_codes)').all().some(column => column.name === 'contact')) {
      this.db.exec('ALTER TABLE account_codes ADD COLUMN contact TEXT');
    }
  }

  hasAdmin(): boolean {
    return !!this.db.prepare("SELECT 1 FROM users WHERE role = 'admin' LIMIT 1").get();
  }

  createInvite(adminId: string) {
    const code = randomBytes(32).toString('base64url');
    const now = Date.now();
    const invite = { id: randomUUID(), createdAt: now, expiresAt: now + 24 * 60 * 60_000 };
    this.db.prepare('INSERT INTO invites (id, token_hash, created_by, created_at, expires_at) VALUES (?, ?, ?, ?, ?)')
      .run(invite.id, tokenDigest(code), adminId, invite.createdAt, invite.expiresAt);
    return { ...invite, code };
  }

  listInvites() {
    return this.db.prepare(`
      SELECT invites.id, created_at AS createdAt, expires_at AS expiresAt, users.username AS usedBy,
        CASE WHEN used_by IS NOT NULL THEN 'used' WHEN revoked_at IS NOT NULL THEN 'revoked'
          WHEN expires_at <= ? THEN 'expired' ELSE 'active' END AS status
      FROM invites LEFT JOIN users ON users.id = used_by ORDER BY created_at DESC LIMIT 100
    `).all(Date.now());
  }

  revokeInvite(id: string) {
    const now = Date.now();
    return this.db.prepare('UPDATE invites SET revoked_at = ? WHERE id = ? AND used_by IS NULL AND revoked_at IS NULL AND expires_at > ?')
      .run(now, id, now).changes === 1;
  }

  async addUser(username: string, password: string, contact?: string, enrollment?: Enrollment): Promise<Principal> {
    if (!validUsername(username)) throw new Error('Username harus 3–32 karakter a-z, 0-9, titik, garis bawah, atau tanda hubung.');
    if (password.length < 12 || password.length > 128) {
      throw new Error('Panjang kata sandi harus 12–128 karakter.');
    }
    const user: Principal = { id: randomUUID(), username, role: enrollment?.kind === 'setup' ? 'admin' : 'member' };
    const salt = randomBytes(16);
    const hash = await hashPassword(password, salt);
    this.db.exec('BEGIN IMMEDIATE');
    try {
      if (enrollment?.kind === 'setup' && this.hasAdmin()) throw new EnrollmentClosed();
      if (enrollment?.kind === 'invite' && !this.db.prepare(`SELECT 1 FROM invites
        WHERE token_hash = ? AND used_by IS NULL AND revoked_at IS NULL AND expires_at > ?`)
        .get(enrollment.digest, Date.now())) throw new EnrollmentClosed();
      if (this.db.prepare('SELECT 1 FROM users WHERE username = ?').get(username)) {
        throw new AccountConflict('Username sudah digunakan.');
      }
      if (contact && this.db.prepare('SELECT 1 FROM login_contacts WHERE contact = ?').get(contact)) {
        throw new AccountConflict('Kontak sudah digunakan.');
      }
      this.db.prepare('INSERT INTO users (id, username, salt, password_hash, role) VALUES (?, ?, ?, ?, ?)')
        .run(user.id, username, salt, hash, user.role);
      if (contact) {
        this.db.prepare('INSERT INTO login_contacts (user_id, contact) VALUES (?, ?)').run(user.id, contact);
      }
      if (enrollment?.kind === 'invite') {
        const used = this.db.prepare(`
          UPDATE invites SET used_by = ? WHERE token_hash = ? AND used_by IS NULL
            AND revoked_at IS NULL AND expires_at > ?
        `).run(user.id, enrollment.digest, Date.now());
        if (used.changes !== 1) throw new EnrollmentClosed();
      }
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
    return user;
  }

  async signIn(login: string, password: string): Promise<{ token: string; user: Principal } | null> {
    const account = this.db.prepare(`
      SELECT id, username, role, salt, password_hash AS passwordHash FROM users
      WHERE disabled = 0 AND (username = :login OR id = (SELECT user_id FROM login_contacts WHERE contact = :contact))
      ORDER BY (username = :login) DESC LIMIT 1
    `).get({ login, contact: normalizeContact(login) }) as Account | undefined;
    const candidate = await hashPassword(password, account?.salt ?? dummySalt);
    const matches = timingSafeEqual(candidate, account?.passwordHash ?? dummyHash);
    if (!account || !matches) return null;
    return this.createSession({ id: account.id, username: account.username, role: account.role }, account.passwordHash);
  }

  createSession(user: Principal, expectedHash?: Uint8Array): { token: string; user: Principal } | null {
    const token = randomBytes(32).toString('base64url');
    const now = Date.now();
    this.db.prepare('DELETE FROM sessions WHERE expires_at <= ?').run(now);
    const saved = this.db.prepare(`
      INSERT INTO sessions (token_hash, user_id, expires_at)
      SELECT ?, id, ? FROM users WHERE id = ? AND disabled = 0 AND (? IS NULL OR password_hash = ?)
    `).run(tokenDigest(token), now + sessionLifetime, user.id, expectedHash ?? null, expectedHash ?? null);
    return saved.changes === 1 ? { token, user } : null;
  }

  getSession(digest: string): Session | null {
    const record = this.db.prepare(`
      SELECT users.id, users.username, users.role, sessions.expires_at AS expiresAt
      FROM sessions JOIN users ON users.id = sessions.user_id
      WHERE sessions.token_hash = ? AND sessions.expires_at > ? AND users.disabled = 0
    `).get(digest, Date.now()) as (Principal & { expiresAt: number }) | undefined;
    if (!record) return null;
    const { expiresAt, ...user } = record;
    return { user, expiresAt };
  }

  revoke(digest: string): void {
    this.db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(digest);
  }

  identities(userId: string) {
    const record = this.db.prepare(`SELECT contact, verified_contacts.user_id IS NOT NULL AS verified
      FROM login_contacts LEFT JOIN verified_contacts USING (user_id) WHERE user_id = ?`).get(userId);
    return { contact: record?.contact as string | undefined ?? null, verified: !!record?.verified };
  }

  async checkPassword(userId: string, password: string) {
    const record = this.db.prepare('SELECT salt, password_hash AS hash FROM users WHERE id = ? AND disabled = 0')
      .get(userId) as { salt: Uint8Array; hash: Uint8Array } | undefined;
    const candidate = await hashPassword(password, record?.salt ?? dummySalt);
    const matches = timingSafeEqual(candidate, record?.hash ?? dummyHash);
    return !!record && matches && !!this.db.prepare('SELECT 1 FROM users WHERE id = ? AND disabled = 0 AND password_hash = ?')
      .get(userId, record.hash);
  }

  contactTaken(userId: string, contact: string) {
    return !!this.db.prepare('SELECT 1 FROM login_contacts WHERE contact = ? AND user_id <> ?').get(contact, userId);
  }

  recoveryAccount(login: string, verifiedOnly: boolean): string | null {
    const record = this.db.prepare(`SELECT users.id FROM users LEFT JOIN login_contacts ON login_contacts.user_id = users.id
      LEFT JOIN verified_contacts ON verified_contacts.user_id = users.id
      WHERE users.disabled = 0 AND (users.username = ? OR login_contacts.contact = ?)
        AND (? = 0 OR verified_contacts.user_id IS NOT NULL) LIMIT 1`).get(login, normalizeContact(login), Number(verifiedOnly));
    return record?.id as string | undefined ?? null;
  }

  storeCode(userId: string, purpose: CodePurpose, digest: string, cooldown = false, contact: string | null = null) {
    const now = Date.now();
    return this.db.prepare(`INSERT INTO account_codes (user_id, purpose, digest, expires_at, contact) VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(user_id, purpose) DO UPDATE SET digest = excluded.digest, expires_at = excluded.expires_at,
        contact = excluded.contact, attempts = 0
      WHERE ? = 0 OR account_codes.expires_at <= ?`).run(userId, purpose, digest, now + 600_000, contact, Number(cooldown), now + 540_000).changes === 1;
  }

  private redeemCode(userId: string, purpose: CodePurpose, digest: string) {
    const row = this.db.prepare('SELECT digest, contact FROM account_codes WHERE user_id = ? AND purpose = ? AND expires_at > ? AND attempts < 5')
      .get(userId, purpose, Date.now());
    if (!row) return false;
    if (!timingSafeEqual(Buffer.from(row.digest as string, 'hex'), Buffer.from(digest, 'hex'))) {
      this.db.prepare('UPDATE account_codes SET attempts = attempts + 1 WHERE user_id = ? AND purpose = ?').run(userId, purpose);
      return false;
    }
    this.db.prepare('DELETE FROM account_codes WHERE user_id = ? AND purpose = ?').run(userId, purpose);
    return { contact: row.contact as string | null };
  }

  verifyContact(userId: string, digest: string) {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const verification = this.redeemCode(userId, 'verify', digest);
      const contact = verification && verification.contact;
      const verified = !!contact && !this.contactTaken(userId, contact);
      if (verified) {
        if (this.identities(userId).contact !== contact) {
          this.db.prepare("DELETE FROM account_codes WHERE user_id = ? AND purpose = 'reset'").run(userId);
        }
        this.db.prepare('INSERT INTO login_contacts VALUES (?, ?) ON CONFLICT(user_id) DO UPDATE SET contact = excluded.contact')
          .run(userId, contact);
        this.db.prepare('INSERT INTO verified_contacts VALUES (?) ON CONFLICT DO NOTHING').run(userId);
      }
      this.db.exec('COMMIT');
      return verified;
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  async resetPassword(userId: string, purpose: 'reset' | 'manual', digest: string, password: string) {
    const salt = randomBytes(16);
    const hash = await hashPassword(password, salt);
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const allowed = this.isActive(userId) && !!this.redeemCode(userId, purpose, digest);
      if (allowed) {
        this.db.prepare('UPDATE users SET salt = ?, password_hash = ? WHERE id = ?').run(salt, hash, userId);
        this.db.prepare('DELETE FROM sessions WHERE user_id = ?').run(userId);
        this.db.prepare("DELETE FROM account_codes WHERE user_id = ? AND purpose IN ('reset', 'manual')").run(userId);
      }
      this.db.exec('COMMIT');
      return allowed;
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  listMembers() {
    return this.db.prepare(`
      SELECT users.id, username, role, disabled, display_name AS displayName
      FROM users LEFT JOIN profiles ON profiles.user_id = users.id ORDER BY username
    `).all();
  }

  setMemberDisabled(id: string, disabled: boolean) {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const changed = this.db.prepare("UPDATE users SET disabled = ? WHERE id = ? AND role = 'member'")
        .run(Number(disabled), id).changes === 1;
      if (changed && disabled) {
        this.db.prepare('DELETE FROM sessions WHERE user_id = ?').run(id);
        this.db.prepare('DELETE FROM account_codes WHERE user_id = ?').run(id);
        this.db.prepare('DELETE FROM pending_messages WHERE sender_id = ? OR recipient_id = ?').run(id, id);
      }
      this.db.exec('COMMIT');
      return changed;
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  getOfficeHours(): OfficeHours {
    const row = this.db.prepare('SELECT hours FROM office_settings WHERE id = 1').get();
    return row ? JSON.parse(row.hours as string) as OfficeHours : defaultHours;
  }

  getServerPort(): number | null {
    const row = this.db.prepare('SELECT port FROM listener_settings WHERE id = 1').get();
    return row ? Number(row.port) : null;
  }

  setServerPort(port: number) {
    this.db.prepare('INSERT INTO listener_settings VALUES (1, ?) ON CONFLICT(id) DO UPDATE SET port = excluded.port').run(port);
  }

  checkDatabase(): void {
    this.db.prepare('SELECT id FROM listener_settings LIMIT 1').get();
  }

  setOfficeHours(hours: OfficeHours, deliveryAt: number) {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      this.db.prepare('INSERT INTO office_settings VALUES (1, ?) ON CONFLICT(id) DO UPDATE SET hours = excluded.hours')
        .run(JSON.stringify(hours));
      this.db.prepare('UPDATE pending_messages SET due_at = ?').run(deliveryAt);
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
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
             ELSE latest.text END AS text,
        (SELECT COUNT(*) FROM messages WHERE sender_id = users.id AND recipient_id = :userId
          AND id > COALESCE(read_positions.last_id, 0)) AS unreadCount
      FROM users
      LEFT JOIN profiles ON profiles.user_id = users.id
      LEFT JOIN read_positions ON read_positions.user_id = :userId AND read_positions.peer_id = users.id
      LEFT JOIN messages AS latest ON latest.id = (
        SELECT MAX(id) FROM (
          SELECT MAX(id) AS id FROM messages WHERE sender_id = :userId AND recipient_id = users.id
          UNION ALL
          SELECT MAX(id) AS id FROM messages WHERE sender_id = users.id AND recipient_id = :userId
        )
      )
      WHERE users.id <> :userId AND (users.disabled = 0 OR latest.id IS NOT NULL)
      ORDER BY users.username
    `).all({ userId }) as unknown as (UserProfile & { text: string | null; createdAt: number | null; unreadCount: number })[];
    return rows.map(({ text, createdAt, ...profile }) => ({
      ...profile,
      lastMessage: text !== null && createdAt !== null ? { text, createdAt } : null,
    }));
  }

  markRead(userId: string, peerId: string, lastId: number) {
    return this.db.prepare(`
      INSERT INTO read_positions(user_id, peer_id, last_id)
      SELECT ?, ?, id FROM messages WHERE id = ? AND sender_id = ? AND recipient_id = ?
      ON CONFLICT(user_id, peer_id) DO UPDATE SET last_id = excluded.last_id
      WHERE excluded.last_id > read_positions.last_id
    `).run(userId, peerId, lastId, peerId, userId).changes === 1;
  }

  hasUser(userId: string): boolean {
    return this.db.prepare('SELECT 1 FROM users WHERE id = ?').get(userId) !== undefined;
  }

  isActive(userId: string): boolean {
    return !!this.db.prepare('SELECT 1 FROM users WHERE id = ? AND disabled = 0').get(userId);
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

    const existing = this.findMessage(senderId, clientId);
    if (!existing || existing.recipientId !== recipientId || existing.text !== text) return null;
    return { message: existing, created: false };
  }

  findMessage(senderId: string, clientId: string): ChatMessage | undefined {
    return this.db.prepare(`
      SELECT ${messageColumns} FROM messages WHERE sender_id = ? AND client_id = ?
    `).get(senderId, clientId) as ChatMessage | undefined;
  }

  findPending(senderId: string, clientId: string) {
    return this.db.prepare(`SELECT ${pendingColumns} FROM pending_messages WHERE sender_id = ? AND client_id = ?`)
      .get(senderId, clientId) as PendingMessage | undefined;
  }

  listPending(senderId: string, recipientId: string) {
    return this.db.prepare(`SELECT ${pendingColumns} FROM pending_messages WHERE sender_id = ? AND recipient_id = ? ORDER BY due_at`)
      .all(senderId, recipientId) as unknown as PendingMessage[];
  }

  queueMessage(message: PendingMessage) {
    this.db.prepare('INSERT INTO pending_messages VALUES (:senderId, :recipientId, :clientId, :text, :dueAt)')
      .run(message);
  }

  cancelPending(senderId: string, recipientId: string, clientId: string) {
    return this.db.prepare('DELETE FROM pending_messages WHERE sender_id = ? AND recipient_id = ? AND client_id = ?')
      .run(senderId, recipientId, clientId).changes === 1;
  }

  publishDue(now = Date.now()) {
    const delivered: ChatMessage[] = [];
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const pending = this.db.prepare(`
        SELECT ${pendingColumns} FROM pending_messages
        WHERE due_at <= ? AND EXISTS (SELECT 1 FROM users WHERE id = sender_id AND disabled = 0)
          AND EXISTS (SELECT 1 FROM users WHERE id = recipient_id AND disabled = 0)
        ORDER BY due_at, rowid LIMIT 50
      `).all(now) as unknown as PendingMessage[];
      for (const { senderId, recipientId, clientId, text } of pending) {
        const saved = this.saveMessage(senderId, recipientId, clientId, text);
        if (saved?.created) delivered.push(saved.message);
        this.cancelPending(senderId, recipientId, clientId);
      }
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
    return delivered;
  }

  close(): void {
    this.db.close();
  }
}
