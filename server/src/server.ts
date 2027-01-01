import { createServer, type ServerOptions } from 'node:https';
import express, { type ErrorRequestHandler, type NextFunction, type Request, type Response } from 'express';
import { rateLimit } from 'express-rate-limit';
import { Server } from 'socket.io';
import { createCallSignaling } from './call-signaling.js';
import { AccountConflict, normalizeContact, Store, tokenDigest, validUsername } from './store.js';

function bearerDigest(request: Request): string | null {
  return tokenDigest(/^Bearer (\S+)$/i.exec(request.get('Authorization') ?? '')?.[1]);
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

export function createNetConnect(store: Store, tls: ServerOptions) {
  const app = express();
  const https = createServer({ minVersion: 'TLSv1.2', ...tls }, app);
  const io = new Server(https, { transports: ['websocket'], maxHttpBufferSize: 16_384 });
  const attachCallSignaling = createCallSignaling(io, (userId) => store.getProfile(userId));

  app.disable('x-powered-by');
  app.use('/api/v1', (_request, response, next) => {
    response.set('Cache-Control', 'no-store');
    next();
  });
  app.get('/api/v1/health', (_request, response) => {
    response.json({ service: 'NetConnect', apiVersion: 1 });
  });

  function requireSession(request: Request, response: Response, next: NextFunction) {
    const digest = bearerDigest(request);
    const session = digest && store.getSession(digest);
    if (!session) {
      response.status(401).json({ code: 'SESSION_EXPIRED', message: 'Sesi berakhir. Silakan masuk kembali.' });
      return;
    }
    response.locals.userId = session.user.id;
    next();
  }

  app.post('/api/v1/register', rateLimit({
    windowMs: 60_000,
    limit: 8,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    message: { code: 'RATE_LIMITED', message: 'Terlalu banyak percobaan. Coba lagi sebentar.' },
  }), express.json({ limit: '4kb' }), async (request, response) => {
    const { username, contact, password } = request.body ?? {};
    const handle = typeof username === 'string' ? username.trim().toLowerCase() : '';
    const normalized = typeof contact === 'string' ? normalizeContact(contact) : null;
    if (!validUsername(handle) || normalizeContact(handle) || !normalized ||
        typeof password !== 'string' || password.length < 12 || password.length > 128) {
      response.status(400).json({ code: 'INVALID_INPUT', message: 'Periksa username, email atau nomor HP, dan kata sandi 12–128 karakter.' });
      return;
    }
    try {
      const user = await store.addUser(handle, password, normalized);
      const session = store.createSession(user);
      io.emit('profile:changed', { userId: user.id });
      response.status(201).json(session);
    } catch (error) {
      if (!(error instanceof AccountConflict)) throw error;
      response.status(409).json({ code: 'ACCOUNT_EXISTS', message: 'Username atau kontak sudah terdaftar.' });
    }
  });

  app.post('/api/v1/session', rateLimit({
    windowMs: 60_000,
    limit: 15,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    message: { code: 'RATE_LIMITED', message: 'Terlalu banyak percobaan. Coba lagi sebentar.' },
  }), express.json({ limit: '4kb' }), async (request, response) => {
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
    response.json(session);
  });
  app.get('/api/v1/session', (request, response) => {
    const digest = bearerDigest(request);
    const session = digest && store.getSession(digest);
    if (!session) {
      response.status(401).json({ code: 'SESSION_EXPIRED', message: 'Sesi berakhir. Silakan masuk kembali.' });
      return;
    }
    response.json({ user: session.user });
  });
  app.delete('/api/v1/session', (request, response) => {
    const digest = bearerDigest(request);
    if (digest) {
      store.revoke(digest);
      io.in(digest).disconnectSockets(true);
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
    const saved = store.saveMessage(userId, peerId, clientId, text);
    if (!saved) {
      response.status(409).json({ code: 'MESSAGE_ID_CONFLICT', message: 'Pesan ini memakai ID berbeda dari isinya.' });
      return;
    }
    if (saved.created) {
      io.to(`user:${peerId}`).emit('chat:changed', { peerId: userId });
      io.to(`user:${userId}`).emit('chat:changed', { peerId });
    }
    response.status(saved.created ? 201 : 200).json({ message: saved.message });
  });
  app.use('/api/v1/chat', chat);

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
    const digest = tokenDigest(socket.handshake.auth.token);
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

  return { https, io };
}
