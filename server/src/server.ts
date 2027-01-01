import { createServer, type ServerOptions } from 'node:https';
import { createHmac, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import { createServer as createTcpServer } from 'node:net';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import express, { type ErrorRequestHandler, type NextFunction, type Request, type Response } from 'express';
import { rateLimit } from 'express-rate-limit';
import { Server } from 'socket.io';
import { createCallSignaling } from './call-signaling.js';
import { browserClient, clearSession, cookieDigest, requestDigest, sameOrigin, writeSession } from './http-session.js';
import { readOfficeHours, workStatus } from './office-hours.js';
import { measureInternet, startServerMonitor, type InternetSample } from './server-monitor.js';
import type { RecoveryDelivery } from './recovery-delivery.js';
import { AccountConflict, EnrollmentClosed, normalizeContact, Store, tokenDigest, validUsername } from './store.js';

const webRoot = fileURLToPath(new URL('../web/', import.meta.url));
type ServerConfig = {
  bootstrap?: { digest: string; lanOrigin: string; completed(): void };
  now?: () => number;
  delivery?: RecoveryDelivery;
  internetTest?: () => Promise<InternetSample>;
};

// https://fetch.spec.whatwg.org/#port-blocking
const browserBlockedPorts = new Set([1719, 1720, 1723, 2049, 3659, 4045, 4190, 5060, 5061, 6000,
  6566, 6665, 6666, 6667, 6668, 6669, 6679, 6697, 10080]);

function probePort(port: number, host: string) {
  return new Promise<boolean>((resolve, reject) => {
    const probe = createTcpServer();
    probe.once('error', (error: NodeJS.ErrnoException) => {
      if (error.code === 'EADDRINUSE' || error.code === 'EACCES') resolve(false);
      else reject(error);
    });
    probe.listen({ port, host, exclusive: true }, () => probe.close(() => resolve(true)));
  });
}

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
  const calls = createCallSignaling(io, (userId) => store.getProfile(userId), () => availability().open);
  const monitor = startServerMonitor();
  let configuredPort = store.getServerPort();
  let internet: InternetSample | null = null;
  let runningInternetTest = false;

  const rateMessage = { code: 'RATE_LIMITED', message: 'Too many attempts. Try again shortly.' };
  const limit = (maximum: number) => rateLimit({ windowMs: 60_000, limit: maximum,
    standardHeaders: 'draft-8', legacyHeaders: false, message: rateMessage });

  app.disable('x-powered-by');
  app.use((_request, response, next) => {
    response.set({
      'Content-Security-Policy': "default-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'; img-src 'self' data: blob:",
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
      'Permissions-Policy': 'camera=(self), microphone=(self)',
    });
    next();
  });
  app.use('/assets', express.static(join(webRoot, 'assets'), { index: false, dotfiles: 'deny' }));

  app.get(['/setup', '/', '/chat', '/admin'], (request, response) => {
    if (request.path === '/setup') {
      if (!needsSetup() || !setupLocal(request)) {
        response.status(404).send('The setup page is unavailable.');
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
        response.status(403).send('The dashboard is available to administrators.');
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
      response.status(403).json({ code: 'ORIGIN_DENIED', message: 'Open NetConnect from the same server address.' });
      return;
    }
    if (needsSetup() && request.path !== '/setup') {
      response.status(503).json({ code: 'SETUP_REQUIRED', message: 'Set up the first administrator from the server PC.' });
      return;
    }
    next();
  });

  app.post('/api/v1/setup', limit(5), express.json({ limit: '4kb' }), async (request, response) => {
    const setup = config.bootstrap;
    if (!setup || !needsSetup() || !setupLocal(request)) {
      response.status(404).json({ code: 'SETUP_CLOSED', message: 'Admin setup is unavailable.' });
      return;
    }
    const digest = tokenDigest(request.body?.code);
    if (!digest || !timingSafeEqual(Buffer.from(digest, 'hex'), Buffer.from(setup.digest, 'hex'))) {
      response.status(403).json({ code: 'INVALID_SETUP_CODE', message: 'Invalid setup code. Check the code on the server PC.' });
      return;
    }
    const input = accountInput(request.body ?? {});
    if (!input) {
      response.status(400).json({ code: 'INVALID_INPUT', message: 'Check the username, contact and 12–128 character password.' });
      return;
    }
    try {
      await store.addUser(input.username, input.password, input.contact, { kind: 'setup' });
    } catch (error) {
      if (error instanceof EnrollmentClosed || error instanceof AccountConflict) {
        response.status(409).json({ code: 'SETUP_CONFLICT', message: 'An admin already exists or the username or contact is in use.' });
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
      response.status(401).json({ code: 'SESSION_EXPIRED', message: 'Session expired. Sign in again.' });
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
      response.status(403).json({ code: 'ADMIN_REQUIRED', message: 'Administrator access is required.' });
      return;
    }
    next();
  });
  admin.get('/invites', (_request, response) => response.json({ invites: store.listInvites() }));
  admin.post('/invites', limit(20), (_request, response) => response.status(201).json({ invite: store.createInvite(response.locals.userId) }));
  admin.delete('/invites/:id', (request, response) => {
    if (!store.revokeInvite(request.params.id)) {
      response.status(404).json({ code: 'INVITE_INACTIVE', message: 'No active invitation was found.' });
      return;
    }
    response.status(204).end();
  });
  admin.get('/members', (_request, response) => response.json({ members: store.listMembers() }));
  admin.get('/statistics', (_request, response) => {
    const members = store.listMembers();
    const connected = new Set([...io.sockets.sockets.values()].map(socket => socket.data.user?.id).filter(Boolean));
    response.json({
      total: members.length, admins: members.filter(member => member.role === 'admin').length,
      active: members.filter(member => member.disabled === 0).length,
      disabled: members.filter(member => member.disabled !== 0).length,
      online: members.filter(member => connected.has(member.id)).length,
    });
  });
  admin.post<{ id: string }>('/members/:id/recovery', limit(10), (request, response) => {
    const id = request.params.id;
    const member = store.listMembers().find(member => member.id === id && member.role === 'member' && member.disabled === 0);
    if (!member) {
      response.status(404).json({ code: 'MEMBER_NOT_FOUND', message: 'No active member was found.' });
      return;
    }
    const code = randomBytes(32).toString('base64url');
    store.storeCode(id, 'manual', tokenDigest(code)!);
    response.status(201).json({ code });
  });
  admin.patch<{ id: string }>('/members/:id', express.json({ limit: '1kb' }), (request, response) => {
    const disabled = request.body?.disabled;
    if (typeof disabled !== 'boolean') {
      response.status(400).json({ code: 'INVALID_MEMBER', message: 'Invalid member status.' });
      return;
    }
    const id = request.params.id;
    if (!store.setMemberDisabled(id, disabled)) {
      response.status(404).json({ code: 'MEMBER_NOT_FOUND', message: 'Member account not found.' });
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
      response.status(400).json({ code: 'INVALID_HOURS', message: 'Select working days, a time zone, and an end time after the start time.' });
      return;
    }
    const time = now();
    store.setOfficeHours(hours, workStatus(hours, time).nextAt ?? time);
    io.emit('office:changed');
    response.json(hours);
  });
  function listener() {
    const address = https.address();
    if (typeof address !== 'object' || !address) throw new Error('HTTPS listener is not active');
    const savedPort = configuredPort ?? address.port;
    return { address: address.address, port: address.port, savedPort, restartRequired: address.port !== savedPort };
  }
  admin.get('/server', (_request, response) => {
    const before = performance.now();
    let databaseMs: number | null = null;
    try {
      store.checkDatabase();
      databaseMs = Math.round((performance.now() - before) * 100) / 100;
    } catch (error) {
      console.warn('NetConnect database health check failed', error instanceof Error ? error.name : 'Error');
    }
    response.json({
      ...monitor.snapshot(), databaseMs, sockets: io.sockets.sockets.size, calls: calls.count(),
      listener: listener(), internet,
    });
  });
  admin.put('/server/port', limit(12), express.json({ limit: '1kb' }), async (request, response) => {
    const port = request.body?.port;
    if (!Number.isInteger(port) || port < 1024 || port > 65535) {
      response.status(400).json({ code: 'INVALID_PORT', message: 'Enter an HTTPS port between 1024 and 65535.' });
      return;
    }
    if (browserBlockedPorts.has(port)) {
      response.status(400).json({ code: 'BROWSER_BLOCKED_PORT', message: 'Browsers block this port. Choose a different port.' });
      return;
    }
    const active = listener();
    if (port !== active.port && !await probePort(port, active.address)) {
      response.status(409).json({ code: 'PORT_UNAVAILABLE', message: 'This port is in use or reserved. Choose a different port.' });
      return;
    }
    if (!store.getSession(requestDigest(request)!)) {
      response.status(401).json({ code: 'SESSION_EXPIRED', message: 'Session expired. Sign in again.' });
      return;
    }
    store.setServerPort(port);
    configuredPort = port;
    response.json(listener());
  });
  admin.post('/server/internet-test', async (_request, response) => {
    if (runningInternetTest) {
      response.status(409).json({ code: 'INTERNET_TEST_RUNNING', message: 'An internet test is already running.' });
      return;
    }
    if (!internet || Date.now() - internet.checkedAt >= 60_000) {
      runningInternetTest = true;
      try { internet = await (config.internetTest ?? measureInternet)(); }
      finally { runningInternetTest = false; }
    }
    response.json({ internet });
  });
  app.use('/api/v1/admin', admin);
  app.get('/api/v1/office', requireSession, (_request, response) => response.json(availability()));

  app.post('/api/v1/register', limit(8), express.json({ limit: '4kb' }), async (request, response) => {
    const digest = tokenDigest(request.body?.inviteCode);
    if (!digest) {
      response.status(403).json({ code: 'INVITE_REQUIRED', message: 'Enter the invitation code from your administrator.' });
      return;
    }
    const input = accountInput(request.body ?? {});
    if (!input) {
      response.status(400).json({ code: 'INVALID_INPUT', message: 'Check the username, email or phone number, and 12–128 character password.' });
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
        response.status(403).json({ code: 'INVITE_INACTIVE', message: 'The invitation code is invalid, expired or used.' });
        return;
      }
      if (!(error instanceof AccountConflict)) throw error;
      response.status(409).json({ code: 'ACCOUNT_EXISTS', message: 'The username or contact is already in use.' });
    }
  });

  app.post('/api/v1/session', limit(15), express.json({ limit: '4kb' }), async (request, response) => {
    const identifier = request.body?.login ?? request.body?.username;
    const login = typeof identifier === 'string' ? identifier.trim().toLowerCase() : '';
    const password = request.body?.password;
    if ((!validUsername(login) && !normalizeContact(login)) || typeof password !== 'string' || password.length < 1 || password.length > 128) {
      response.status(400).json({ code: 'INVALID_INPUT', message: 'Check your account identifier and password.' });
      return;
    }
    const session = await store.signIn(login, password);
    if (!session) {
      response.status(401).json({ code: 'INVALID_CREDENTIALS', message: 'Incorrect account or password.' });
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
    response.status(202).json({ message: 'A code will be sent if the contact is verified and delivery is available. Contact your admin for offline recovery.' });
  });
  app.post('/api/v1/recovery/reset', limit(10), express.json({ limit: '4kb' }), async (request, response) => {
    const { login, code, password } = request.body ?? {};
    if (typeof login !== 'string' || login.length > 254 || typeof code !== 'string' ||
        typeof password !== 'string' || password.length < 12 || password.length > 128) {
      response.status(400).json({ code: 'INVALID_INPUT', message: 'Enter your account, code and new 12–128 character password.' });
      return;
    }
    const otp = /^\d{8}$/.test(code);
    const digest = otp ? otpDigest(code) : tokenDigest(code);
    const id = digest && store.recoveryAccount(login.trim().toLowerCase(), otp);
    if (!id || !digest || !await store.resetPassword(id, otp ? 'reset' : 'manual', digest, password)) {
      response.status(400).json({ code: 'INVALID_RECOVERY', message: 'The account or recovery code is invalid or expired.' });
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
      response.status(400).json({ code: 'INVALID_INPUT', message: 'Invalid contact or password.' });
      return;
    }
    if (!config.delivery?.available(normalized)) {
      response.status(503).json({ code: 'DELIVERY_UNAVAILABLE', message: 'Delivery for this contact is not configured.' });
      return;
    }
    if (store.contactTaken(id, normalized)) {
      response.status(409).json({ code: 'CONTACT_CONFLICT', message: 'This contact is already in use.' });
      return;
    }
    sendOtp(id, normalized, 'verify');
    response.status(202).json({ message: 'Verification code requested.' });
  });
  app.post('/api/v1/contact/verify', requireSession, limit(10), express.json({ limit: '1kb' }), (request, response) => {
    const code = request.body?.code;
    if (typeof code !== 'string' || !/^\d{8}$/.test(code) || !store.verifyContact(response.locals.userId, otpDigest(code))) {
      response.status(400).json({ code: 'INVALID_CODE', message: 'The verification code is incorrect or expired.' });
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
      response.status(400).json({ code: 'INVALID_PROFILE', message: 'Use a single line and up to 48 characters for the display name.' });
      return;
    }
    let image: Buffer | null | undefined;
    try {
      image = readAvatar(avatar);
    } catch {
      response.status(400).json({ code: 'INVALID_AVATAR', message: 'Invalid profile photo.' });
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
      response.status(404).json({ code: 'AVATAR_NOT_FOUND', message: 'Profile photo unavailable.' });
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
      response.status(404).json({ code: 'PEER_NOT_FOUND', message: 'Contact not found.' });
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
      response.status(400).json({ code: 'INVALID_CURSOR', message: 'Invalid message position.' });
      return;
    }
    response.json(store.listMessages(response.locals.userId, peerId, { id: cursor, direction }));
  });
  chat.put('/with/:peerId/read', express.json({ limit: '1kb' }), (request, response) => {
    const peerId = chatPeer(request, response);
    if (!peerId) return;
    const lastId = request.body?.lastId;
    if (!Number.isSafeInteger(lastId) || lastId <= 0) {
      response.status(400).json({ code: 'INVALID_CURSOR', message: 'Invalid message position.' });
      return;
    }
    const userId: string = response.locals.userId;
    if (store.markRead(userId, peerId, lastId)) io.to(`user:${userId}`).emit('chat:changed', { peerId });
    response.status(204).end();
  });
  chat.post('/with/:peerId/messages', express.json({ limit: '16kb' }), (request, response) => {
    const peerId = chatPeer(request, response);
    if (!peerId) return;
    const userId: string = response.locals.userId;
    const clientId = request.body?.clientId;
    const text = typeof request.body?.text === 'string' ? request.body.text.trim() : '';
    if (typeof clientId !== 'string' || !/^[a-zA-Z0-9_-]{22}$/.test(clientId) || !text || text.length > 2000) {
      response.status(400).json({ code: 'INVALID_MESSAGE', message: 'A message must contain 1–2000 characters.' });
      return;
    }
    const existing = store.findMessage(userId, clientId);
    const pending = store.findPending(userId, clientId);
    const submitted = existing ?? pending;
    if (submitted && (submitted.recipientId !== peerId || submitted.text !== text)) {
      response.status(409).json({ code: 'MESSAGE_ID_CONFLICT', message: 'This message ID is already assigned to different content.' });
      return;
    }
    if (existing) { response.json({ message: existing }); return; }
    if (pending) { response.status(202).json({ scheduled: pending }); return; }
    if (!store.isActive(peerId)) {
      response.status(409).json({ code: 'PEER_INACTIVE', message: 'The contact is disabled.' });
      return;
    }
    const office = availability();
    if (!office.open) {
      if (request.body?.schedule !== true) {
        response.status(409).json({ code: 'OFFICE_CLOSED', message: 'Working hours have ended. Schedule the message for the next working hours.', nextAt: office.nextAt });
        return;
      }
      if (store.listPending(userId, peerId).length >= 100) {
        response.status(409).json({ code: 'QUEUE_FULL', message: 'The message queue is full. Cancel a scheduled message first.' });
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
      response.status(409).json({ code: 'MESSAGE_ID_CONFLICT', message: 'This message ID is already assigned to different content.' });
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
      response.status(404).json({ code: 'MESSAGE_NOT_PENDING', message: 'The message was sent or could not be found.' });
      return;
    }
    io.to(`user:${response.locals.userId}`).emit('chat:changed', { peerId });
    response.status(204).end();
  });
  app.use('/api/v1/chat', chat);

  app.use('/api/v1', (_request, response) =>
    response.status(404).json({ code: 'NOT_FOUND', message: 'This feature is unavailable on the server.' }));

  const handleError: ErrorRequestHandler = (error, _request, response, next) => {
    if (response.headersSent) {
      next(error);
      return;
    }
    const badRequest = error.status === 400 || error.status === 413;
    if (!badRequest) console.error('NetConnect request failed', error.name);
    response.status(badRequest ? error.status : 500).json({
      code: badRequest ? 'INVALID_INPUT' : 'SERVER_ERROR',
      message: badRequest ? 'Invalid request data.' : 'The server could not process the request.',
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
      next(Object.assign(new Error('Session expired.'), { data: { code: 'SESSION_EXPIRED' } }));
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
    calls.attach(socket, session.user);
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
  function stopScheduler() {
    clearInterval(scheduler);
    monitor.stop();
  }
  if (!config.bootstrap) https.once('close', stopScheduler);

  return { https, io, flushScheduled, stopScheduler };
}
