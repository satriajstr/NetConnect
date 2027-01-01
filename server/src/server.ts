import { createServer, type ServerOptions } from 'node:https';
import { createHmac, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import express, { type ErrorRequestHandler, type NextFunction, type Request, type Response } from 'express';
import { rateLimit } from 'express-rate-limit';
import { Server } from 'socket.io';
import { createCallSignaling } from './call-signaling.js';
import { browserClient, clearSession, cookieDigest, requestDigest, sameOrigin, writeSession } from './http-session.js';
import { readOfficeHours, workStatus } from './office-hours.js';
import type { RecoveryDelivery } from './recovery-delivery.js';
import { AccountConflict, EnrollmentClosed, normalizeContact, Store, tokenDigest, validUsername } from './store.js';

const webRoot = fileURLToPath(new URL('../web/', import.meta.url));
type ServerConfig = {
  bootstrap?: { digest: string; lanOrigin: string; completed(): void };
  now?: () => number;
  delivery?: RecoveryDelivery;
};

function accountInput(body: Record<string, unknown>) {
  const username = typeof body.username === 'string' ? body.username.trim().toLowerCase() : '';
  const contact = typeof body.contact === 'string' ? normalizeContact(body.contact) : null;
  const password = body.password;
  if (!validUsername(username) || normalizeContact(username) || !contact ||
      typeof password !== 'string' || password.length < 12 || password.length > 128) return null;
  return { username, contact, password };
}

function readCursor(value: unknown): number | null {
  if (typeof value !== 'string' || !/^\d{1,16}$/.test(value)) return null;
  const id = Number(value);
  return Number.isSafeInteger(id) ? id : null;
}

const pngSignature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
function readAvatar(value: unknown): Buffer | null | undefined {
  if (value === undefined || value === null) return value;
  if (typeof value !== 'string' || value.length > 54_000) throw new Error('Invalid avatar');
  const image = Buffer.from(value, 'base64');
  if (image.length < 33 || image.length > 40_000 || image.toString('base64') !== value ||
      !image.subarray(0, 8).equals(pngSignature) || image.toString('ascii', 12, 16) !== 'IHDR' ||
      image.readUInt32BE(16) !== 96 || image.readUInt32BE(20) !== 96) throw new Error('Invalid avatar');
  return image;
}

export function createNetConnect(store: Store, tls: ServerOptions, config: ServerConfig = {}) {
  const app = express();
  const https = createServer({ minVersion: 'TLSv1.2', ...tls }, app);
  const now = config.now ?? Date.now;
  const availability = () => workStatus(store.getOfficeHours(), now());
  const needsSetup = () => !!config.bootstrap && !store.hasAdmin();
  const setupLocal = (request: Request) => request.socket.remoteAddress === '127.0.0.1' &&
    /^(?:127\.0\.0\.1|localhost)(?::\d+)?$/.test(request.get('Host') ?? '');
  const codeSecret = randomBytes(32);
  const otpDigest = (code: string) => createHmac('sha256', codeSecret).update(code).digest('hex');
  const io = new Server(https, { transports: ['websocket'], maxHttpBufferSize: 16_384 });
  const attachCallSignaling = createCallSignaling(io, (userId) => store.getProfile(userId), () => availability().open);

  const rateMessage = { code: 'RATE_LIMITED', message: 'Terlalu banyak percobaan. Coba lagi sebentar.' };
  const limit = (maximum: number) => rateLimit({ windowMs: 60_000, limit: maximum,
    standardHeaders: 'draft-8', legacyHeaders: false, message: rateMessage });

  app.disable('x-powered-by');
  app.use((_request, response, next) => {
    response.set({
      'Content-Security-Policy': "default-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'; img-src 'self' data: blob:",
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
    });
    next();
  });
  app.use('/assets', express.static(join(webRoot, 'assets'), { index: false, dotfiles: 'deny' }));

  app.get(['/setup', '/', '/chat', '/admin'], (request, response) => {
    if (request.path === '/setup') {
      if (!needsSetup() || !setupLocal(request)) {
        response.status(404).send('Halaman setup tidak tersedia.');
        return;
      }
    } else if (needsSetup()) {
      response.redirect('/setup');
      return;
    } else if (request.path === '/admin' || request.path === '/chat') {
      const digest = cookieDigest(request.get('Cookie'));
      const session = digest && store.getSession(digest);
      if (!session) {
        response.redirect('/');
        return;
      }
      if (request.path === '/admin' && session.user.role !== 'admin') {
        response.status(403).send('Dashboard ini khusus admin.');
        return;
      }
    }
    response.set('Cache-Control', 'no-store').sendFile(join(webRoot, 'index.html'));
  });

  app.use('/api/v1', (_request, response, next) => {
    response.set('Cache-Control', 'no-store');
    next();
  });
  app.get('/api/v1/health', (_request, response) => {
    response.json({ service: 'NetConnect', apiVersion: 1, setupRequired: needsSetup() });
  });
  app.use('/api/v1', (request, response, next) => {
    const unsafe = !['GET', 'HEAD', 'OPTIONS'].includes(request.method);
    const origin = request.get('Origin');
    if (unsafe && (origin !== undefined || browserClient(request) || cookieDigest(request.get('Cookie'))) &&
        !sameOrigin(origin, request.get('Host'))) {
      response.status(403).json({ code: 'ORIGIN_DENIED', message: 'Buka halaman NetConnect dari alamat server yang sama.' });
      return;
    }
    if (needsSetup() && request.path !== '/setup') {
      response.status(503).json({ code: 'SETUP_REQUIRED', message: 'Admin pertama perlu disiapkan dari PC server.' });
      return;
    }
    next();
  });

  app.post('/api/v1/setup', limit(5), express.json({ limit: '4kb' }), async (request, response) => {
    const setup = config.bootstrap;
    if (!setup || !needsSetup() || !setupLocal(request)) {
      response.status(404).json({ code: 'SETUP_CLOSED', message: 'Setup admin tidak tersedia.' });
      return;
    }
    const digest = tokenDigest(request.body?.code);
    if (!digest || !timingSafeEqual(Buffer.from(digest, 'hex'), Buffer.from(setup.digest, 'hex'))) {
      response.status(403).json({ code: 'INVALID_SETUP_CODE', message: 'Kode setup salah. Periksa kode di PC server.' });
      return;
    }
    const input = accountInput(request.body ?? {});
    if (!input) {
      response.status(400).json({ code: 'INVALID_INPUT', message: 'Periksa username, kontak, dan kata sandi 12–128 karakter.' });
      return;
    }
    try {
      await store.addUser(input.username, input.password, input.contact, { kind: 'setup' });
    } catch (error) {
      if (error instanceof EnrollmentClosed || error instanceof AccountConflict) {
        response.status(409).json({ code: 'SETUP_CONFLICT', message: 'Admin sudah dibuat atau username maupun kontak sudah terpakai.' });
        return;
      }
      throw error;
    }
    response.set('Connection', 'close').once('finish', setup.completed).status(201).json({ origin: setup.lanOrigin });
  });

  function requireSession(request: Request, response: Response, next: NextFunction) {
    const digest = requestDigest(request);
    const session = digest && store.getSession(digest);
    if (!session) {
      response.status(401).json({ code: 'SESSION_EXPIRED', message: 'Sesi berakhir. Silakan masuk kembali.' });
      return;
    }
    response.locals.userId = session.user.id;
    response.locals.role = session.user.role;
    response.locals.user = session.user;
    next();
  }

  const admin = express.Router();
  admin.use(requireSession, (_request, response, next) => {
    if (response.locals.role !== 'admin') {
      response.status(403).json({ code: 'ADMIN_REQUIRED', message: 'Aksi ini khusus admin.' });
      return;
    }
    next();
  });
  admin.get('/invites', (_request, response) => response.json({ invites: store.listInvites() }));
  admin.post('/invites', limit(20), (_request, response) => response.status(201).json({ invite: store.createInvite(response.locals.userId) }));
  admin.delete('/invites/:id', (request, response) => {
    if (!store.revokeInvite(request.params.id)) {
      response.status(404).json({ code: 'INVITE_INACTIVE', message: 'Undangan aktif tidak ditemukan.' });
      return;
    }
    response.status(204).end();
  });
  admin.get('/members', (_request, response) => response.json({ members: store.listMembers() }));
  admin.post<{ id: string }>('/members/:id/recovery', limit(10), (request, response) => {
    const id = request.params.id;
    const member = store.listMembers().find(member => member.id === id && member.role === 'member' && member.disabled === 0);
    if (!member) {
      response.status(404).json({ code: 'MEMBER_NOT_FOUND', message: 'Anggota aktif tidak ditemukan.' });
      return;
    }
    const code = randomBytes(32).toString('base64url');
    store.storeCode(id, 'manual', tokenDigest(code)!);
    response.status(201).json({ code });
  });
  admin.patch<{ id: string }>('/members/:id', express.json({ limit: '1kb' }), (request, response) => {
    const disabled = request.body?.disabled;
    if (typeof disabled !== 'boolean') {
      response.status(400).json({ code: 'INVALID_MEMBER', message: 'Status anggota tidak valid.' });
      return;
    }
    const id = request.params.id;
    if (!store.setMemberDisabled(id, disabled)) {
      response.status(404).json({ code: 'MEMBER_NOT_FOUND', message: 'Akun anggota tidak ditemukan.' });
      return;
    }
    if (disabled) io.in(`user:${id}`).disconnectSockets(true);
    io.emit('profile:changed', { userId: id });
    response.status(204).end();
  });
  admin.get('/hours', (_request, response) => response.json(store.getOfficeHours()));
  admin.put('/hours', express.json({ limit: '2kb' }), (request, response) => {
    const hours = readOfficeHours(request.body);
    if (!hours) {
      response.status(400).json({ code: 'INVALID_HOURS', message: 'Pilih hari kerja, zona waktu, serta jam masuk sebelum jam pulang.' });
      return;
    }
    const time = now();
    store.setOfficeHours(hours, workStatus(hours, time).nextAt ?? time);
    io.emit('office:changed');
    response.json(hours);
  });
  app.use('/api/v1/admin', admin);
  app.get('/api/v1/office', requireSession, (_request, response) => response.json(availability()));

  app.post('/api/v1/register', limit(8), express.json({ limit: '4kb' }), async (request, response) => {
    const digest = tokenDigest(request.body?.inviteCode);
    if (!digest) {
      response.status(403).json({ code: 'INVITE_REQUIRED', message: 'Masukkan kode undangan dari admin.' });
      return;
    }
    const input = accountInput(request.body ?? {});
    if (!input) {
      response.status(400).json({ code: 'INVALID_INPUT', message: 'Periksa username, email atau nomor HP, dan kata sandi 12–128 karakter.' });
      return;
    }
    try {
      const user = await store.addUser(input.username, input.password, input.contact, { kind: 'invite', digest });
      const session = store.createSession(user);
      if (!session) throw new Error('New account session was unavailable');
      io.emit('profile:changed', { userId: user.id });
      writeSession(request, response, session, 201);
    } catch (error) {
      if (error instanceof EnrollmentClosed) {
        response.status(403).json({ code: 'INVITE_INACTIVE', message: 'Kode undangan salah, kedaluwarsa, atau sudah dipakai.' });
        return;
      }
      if (!(error instanceof AccountConflict)) throw error;
      response.status(409).json({ code: 'ACCOUNT_EXISTS', message: 'Username atau kontak sudah terdaftar.' });
    }
  });

  app.post('/api/v1/session', limit(15), express.json({ limit: '4kb' }), async (request, response) => {
    const identifier = request.body?.login ?? request.body?.username;
    const login = typeof identifier === 'string' ? identifier.trim().toLowerCase() : '';
    const password = request.body?.password;
    if ((!validUsername(login) && !normalizeContact(login)) || typeof password !== 'string' || password.length < 1 || password.length > 128) {
      response.status(400).json({ code: 'INVALID_INPUT', message: 'Periksa email, nomor HP, atau username dan kata sandi.' });
      return;
    }
    const session = await store.signIn(login, password);
    if (!session) {
      response.status(401).json({ code: 'INVALID_CREDENTIALS', message: 'Akun atau kata sandi salah.' });
      return;
    }
    writeSession(request, response, session);
  });
  app.get('/api/v1/session', requireSession, (_request, response) => response.json({ user: response.locals.user }));
  app.delete('/api/v1/session', (request, response) => {
    const digest = requestDigest(request);
    if (digest) {
      store.revoke(digest);
      io.in(digest).disconnectSockets(true);
    }
    clearSession(response);
    response.status(204).end();
  });

  function sendOtp(userId: string, contact: string, purpose: 'reset' | 'verify') {
    if (!config.delivery?.available(contact)) return false;
    const code = randomInt(100_000_000).toString().padStart(8, '0');
    if (store.storeCode(userId, purpose, otpDigest(code), true, purpose === 'verify' ? contact : null)) {
      void config.delivery.send(contact, code).catch(() => console.warn('NetConnect OTP delivery failed'));
    }
    return true;
  }

  app.post('/api/v1/recovery/request', limit(6), express.json({ limit: '2kb' }), (request, response) => {
    const raw = request.body?.login;
    if (typeof raw === 'string' && raw.length <= 254) {
      const id = store.recoveryAccount(raw.trim().toLowerCase(), true);
      if (id) {
        const { contact } = store.identities(id);
        if (contact) sendOtp(id, contact, 'reset');
      }
    }
    response.status(202).json({ message: 'Jika kontak terverifikasi dan pengiriman tersedia, kode akan dikirim. Untuk akses LAN offline, hubungi admin.' });
  });
  app.post('/api/v1/recovery/reset', limit(10), express.json({ limit: '4kb' }), async (request, response) => {
    const { login, code, password } = request.body ?? {};
    if (typeof login !== 'string' || login.length > 254 || typeof code !== 'string' ||
        typeof password !== 'string' || password.length < 12 || password.length > 128) {
      response.status(400).json({ code: 'INVALID_INPUT', message: 'Isi akun, kode, dan kata sandi baru 12–128 karakter.' });
      return;
    }
    const otp = /^\d{8}$/.test(code);
    const digest = otp ? otpDigest(code) : tokenDigest(code);
    const id = digest && store.recoveryAccount(login.trim().toLowerCase(), otp);
    if (!id || !digest || !await store.resetPassword(id, otp ? 'reset' : 'manual', digest, password)) {
      response.status(400).json({ code: 'INVALID_RECOVERY', message: 'Akun atau kode pemulihan tidak valid atau sudah kedaluwarsa.' });
      return;
    }
    io.in(`user:${id}`).disconnectSockets(true);
    clearSession(response);
    response.status(204).end();
  });

  app.get('/api/v1/contact', requireSession, (_request, response) => response.json(store.identities(response.locals.userId)));
  app.post('/api/v1/contact/verify/request', requireSession, limit(6), express.json({ limit: '4kb' }), async (request, response) => {
    const { password, contact } = request.body ?? {};
    const normalized = typeof contact === 'string' ? normalizeContact(contact) : null;
    const id: string = response.locals.userId;
    if (!normalized || typeof password !== 'string' || password.length > 128 ||
        !await store.checkPassword(id, password) || !store.getSession(requestDigest(request)!)) {
      response.status(400).json({ code: 'INVALID_INPUT', message: 'Kontak atau kata sandi tidak valid.' });
      return;
    }
    if (!config.delivery?.available(normalized)) {
      response.status(503).json({ code: 'DELIVERY_UNAVAILABLE', message: 'Pengiriman kode untuk kontak ini belum dikonfigurasi di server.' });
      return;
    }
    if (store.contactTaken(id, normalized)) {
      response.status(409).json({ code: 'CONTACT_CONFLICT', message: 'Kontak tersebut sudah dipakai akun lain.' });
      return;
    }
    sendOtp(id, normalized, 'verify');
    response.status(202).json({ message: 'Kode verifikasi diminta.' });
  });
  app.post('/api/v1/contact/verify', requireSession, limit(10), express.json({ limit: '1kb' }), (request, response) => {
    const code = request.body?.code;
    if (typeof code !== 'string' || !/^\d{8}$/.test(code) || !store.verifyContact(response.locals.userId, otpDigest(code))) {
      response.status(400).json({ code: 'INVALID_CODE', message: 'Kode verifikasi salah atau sudah kedaluwarsa.' });
      return;
    }
    response.status(204).end();
  });

  app.get('/api/v1/profile', requireSession, (_request, response) => {
    response.json({ profile: store.getProfile(response.locals.userId) });
  });
  app.patch('/api/v1/profile', requireSession, express.json({ limit: '56kb' }), (request, response) => {
    const { displayName, avatar } = request.body ?? {};
    const name = typeof displayName === 'string' ? displayName.trim() : null;
    if (displayName !== null && (name === null || name.length > 48 || /[\x00-\x1f\x7f]/.test(name))) {
      response.status(400).json({ code: 'INVALID_PROFILE', message: 'Nama tampilan harus satu baris, maksimal 48 karakter.' });
      return;
    }
    let image: Buffer | null | undefined;
    try {
      image = readAvatar(avatar);
    } catch {
      response.status(400).json({ code: 'INVALID_AVATAR', message: 'Foto profil tidak valid.' });
      return;
    }
    const userId: string = response.locals.userId;
    const profile = store.saveProfile(userId, name || null, image);
    io.emit('profile:changed', { userId });
    response.json({ profile });
  });
  app.get<{ userId: string; avatarId: string }>('/api/v1/profile/avatars/:userId/:avatarId', requireSession, (request, response) => {
    const avatar = store.getAvatar(request.params.userId, request.params.avatarId);
    if (!avatar) {
      response.status(404).json({ code: 'AVATAR_NOT_FOUND', message: 'Foto profil tidak tersedia.' });
      return;
    }
    response.json({ avatar: Buffer.from(avatar).toString('base64') });
  });

  const chat = express.Router();
  chat.use(requireSession);
  function notifyMessage(senderId: string, recipientId: string) {
    io.to(`user:${recipientId}`).emit('chat:changed', { peerId: senderId });
    io.to(`user:${senderId}`).emit('chat:changed', { peerId: recipientId });
  }
  function chatPeer(request: Request<{ peerId: string }>, response: Response) {
    const id = request.params.peerId;
    if (id === response.locals.userId || !store.hasUser(id)) {
      response.status(404).json({ code: 'PEER_NOT_FOUND', message: 'Akun tujuan tidak ditemukan.' });
      return null;
    }
    return id;
  }

  chat.get('/peers', (_request, response) => {
    response.json({ peers: store.listPeers(response.locals.userId) });
  });
  chat.get('/with/:peerId/messages', (request, response) => {
    const peerId = chatPeer(request, response);
    if (!peerId) return;
    const { before, after } = request.query;
    const direction = after === undefined ? 'before' : 'after';
    const value = after ?? before;
    if (value === undefined) {
      response.json(store.listMessages(response.locals.userId, peerId));
      return;
    }
    const cursor = readCursor(value);
    if (cursor === null || (after !== undefined && before !== undefined) || (cursor === 0 && direction === 'before')) {
      response.status(400).json({ code: 'INVALID_CURSOR', message: 'Posisi riwayat tidak valid.' });
      return;
    }
    response.json(store.listMessages(response.locals.userId, peerId, { id: cursor, direction }));
  });
  chat.post('/with/:peerId/messages', express.json({ limit: '16kb' }), (request, response) => {
    const peerId = chatPeer(request, response);
    if (!peerId) return;
    const userId: string = response.locals.userId;
    const clientId = request.body?.clientId;
    const text = typeof request.body?.text === 'string' ? request.body.text.trim() : '';
    if (typeof clientId !== 'string' || !/^[a-zA-Z0-9_-]{22}$/.test(clientId) || !text || text.length > 2000) {
      response.status(400).json({ code: 'INVALID_MESSAGE', message: 'Pesan harus berisi 1–2000 karakter.' });
      return;
    }
    const existing = store.findMessage(userId, clientId);
    const pending = store.findPending(userId, clientId);
    const submitted = existing ?? pending;
    if (submitted && (submitted.recipientId !== peerId || submitted.text !== text)) {
      response.status(409).json({ code: 'MESSAGE_ID_CONFLICT', message: 'Pesan ini memakai ID berbeda dari isinya.' });
      return;
    }
    if (existing) { response.json({ message: existing }); return; }
    if (pending) { response.status(202).json({ scheduled: pending }); return; }
    if (!store.isActive(peerId)) {
      response.status(409).json({ code: 'PEER_INACTIVE', message: 'Akun tujuan sedang nonaktif.' });
      return;
    }
    const office = availability();
    if (!office.open) {
      if (request.body?.schedule !== true) {
        response.status(409).json({ code: 'OFFICE_CLOSED', message: 'Jam kerja berakhir. Pesan bisa dijadwalkan untuk jam kerja berikutnya.', nextAt: office.nextAt });
        return;
      }
      if (store.listPending(userId, peerId).length >= 100) {
        response.status(409).json({ code: 'QUEUE_FULL', message: 'Antrean pesan penuh. Batalkan pesan terjadwal sebelum menambah lagi.' });
        return;
      }
      const scheduled = { senderId: userId, recipientId: peerId, clientId, text, dueAt: office.nextAt };
      store.queueMessage(scheduled);
      io.to(`user:${userId}`).emit('chat:changed', { peerId });
      response.status(202).json({ scheduled });
      return;
    }
    const saved = store.saveMessage(userId, peerId, clientId, text);
    if (!saved) {
      response.status(409).json({ code: 'MESSAGE_ID_CONFLICT', message: 'Pesan ini memakai ID berbeda dari isinya.' });
      return;
    }
    if (saved.created) notifyMessage(userId, peerId);
    response.status(saved.created ? 201 : 200).json({ message: saved.message });
  });
  chat.get<{peerId: string}>('/with/:peerId/scheduled', (request, response) => {
    const peerId = chatPeer(request, response);
    if (peerId) response.json({ items: store.listPending(response.locals.userId, peerId) });
  });
  chat.delete<{peerId: string; clientId: string}>('/with/:peerId/scheduled/:clientId', (request, response) => {
    const peerId = chatPeer(request, response);
    if (!peerId) return;
    if (!store.cancelPending(response.locals.userId, peerId, request.params.clientId)) {
      response.status(404).json({ code: 'MESSAGE_NOT_PENDING', message: 'Pesan sudah terkirim atau tidak ditemukan.' });
      return;
    }
    io.to(`user:${response.locals.userId}`).emit('chat:changed', { peerId });
    response.status(204).end();
  });
  app.use('/api/v1/chat', chat);

  app.use('/api/v1', (_request, response) =>
    response.status(404).json({ code: 'NOT_FOUND', message: 'Fitur ini tidak tersedia di server.' }));

  const handleError: ErrorRequestHandler = (error, _request, response, next) => {
    if (response.headersSent) {
      next(error);
      return;
    }
    const badRequest = error.status === 400 || error.status === 413;
    if (!badRequest) console.error('NetConnect request failed', error.name);
    response.status(badRequest ? error.status : 500).json({
      code: badRequest ? 'INVALID_INPUT' : 'SERVER_ERROR',
      message: badRequest ? 'Data permintaan tidak valid.' : 'Server gagal memproses permintaan.',
    });
  };
  app.use(handleError);

  io.use((socket, next) => {
    const { origin, host, cookie } = socket.handshake.headers;
    const explicit = socket.handshake.auth?.token;
    const digest = !needsSetup() && (origin === undefined || sameOrigin(origin, host)) &&
      (explicit === undefined ? (sameOrigin(origin, host) ? cookieDigest(cookie) : null) : tokenDigest(explicit));
    const session = digest && store.getSession(digest);
    if (!session || !digest) {
      next(Object.assign(new Error('Sesi berakhir.'), { data: { code: 'SESSION_EXPIRED' } }));
      return;
    }
    socket.data.sessionHash = digest;
    next();
  });
  io.on('connection', (socket) => {
    const digest: string = socket.data.sessionHash;
    const session = store.getSession(digest);
    if (!session) {
      socket.disconnect(true);
      return;
    }
    socket.data.user = session.user;
    void socket.join(digest);
    void socket.join(`user:${session.user.id}`);
    attachCallSignaling(socket, session.user);
    const expiry = setTimeout(() => socket.disconnect(true), session.expiresAt - Date.now());
    expiry.unref();
    socket.once('disconnect', () => clearTimeout(expiry));
  });

  function flushScheduled() {
    if (!needsSetup() && availability().open) {
      for (const { senderId, recipientId } of store.publishDue(now())) notifyMessage(senderId, recipientId);
    }
  }
  const scheduler = setInterval(() => {
    try { flushScheduled(); } catch (error) { console.error('NetConnect failed to publish scheduled messages', error instanceof Error ? error.name : 'Error'); }
  }, 5000);
  scheduler.unref();
  if (!config.bootstrap) https.once('close', () => clearInterval(scheduler));

  return { https, io, flushScheduled, stopScheduler: () => clearInterval(scheduler) };
}
