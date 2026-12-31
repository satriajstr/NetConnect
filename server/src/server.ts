import { createServer, type ServerOptions } from 'node:https';
import express, { type ErrorRequestHandler, type Request } from 'express';
import { rateLimit } from 'express-rate-limit';
import { Server } from 'socket.io';
import { Store, tokenDigest, validUsername } from './store.js';

function bearerDigest(request: Request): string | null {
  return tokenDigest(/^Bearer (\S+)$/i.exec(request.get('Authorization') ?? '')?.[1]);
}

export function createNetConnect(store: Store, tls: ServerOptions) {
  const app = express();
  const https = createServer({ minVersion: 'TLSv1.2', ...tls }, app);
  const io = new Server(https, { transports: ['websocket'], maxHttpBufferSize: 16_384 });

  app.disable('x-powered-by');
  app.use('/api/v1', (_request, response, next) => {
    response.set('Cache-Control', 'no-store');
    next();
  });
  app.get('/api/v1/health', (_request, response) => {
    response.json({ service: 'NetConnect', apiVersion: 1 });
  });

  app.post('/api/v1/session', rateLimit({
    windowMs: 60_000,
    limit: 15,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    message: { code: 'RATE_LIMITED', message: 'Terlalu banyak percobaan. Coba lagi sebentar.' },
  }), express.json({ limit: '4kb' }), async (request, response) => {
    const username = typeof request.body?.username === 'string'
      ? request.body.username.trim().toLowerCase() : '';
    const password = request.body?.password;
    if (!validUsername(username) || typeof password !== 'string' || password.length < 1 || password.length > 128) {
      response.status(400).json({ code: 'INVALID_INPUT', message: 'Periksa username dan kata sandi.' });
      return;
    }
    const session = await store.signIn(username, password);
    if (!session) {
      response.status(401).json({ code: 'INVALID_CREDENTIALS', message: 'Username atau kata sandi salah.' });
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
    void socket.join(digest);
    const expiry = setTimeout(() => socket.disconnect(true), session.expiresAt - Date.now());
    expiry.unref();
    socket.once('disconnect', () => clearTimeout(expiry));
  });

  return { https, io };
}
