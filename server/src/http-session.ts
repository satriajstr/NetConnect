import type { Request, Response } from 'express';
import { tokenDigest, type Principal } from './store.js';

export const sessionCookie = '__Host-netconnect';
const cookieOptions = { httpOnly: true, secure: true, sameSite: 'strict', path: '/' } as const;

export function cookieDigest(cookie: string | undefined): string | null {
  const entry = cookie?.split(';').map(part => part.trim()).find(part => part.startsWith(`${sessionCookie}=`));
  return tokenDigest(entry?.slice(sessionCookie.length + 1));
}

export function requestDigest(request: Request): string | null {
  const header = request.get('Authorization');
  return header === undefined ? cookieDigest(request.get('Cookie')) : tokenDigest(/^Bearer (\S+)$/i.exec(header)?.[1]);
}

export function sameOrigin(origin: string | undefined, host: string | undefined): boolean {
  return !!host && origin === `https://${host}`;
}

export function browserClient(request: Request) {
  return request.get('X-NetConnect-Client') === 'web';
}

export function writeSession(request: Request, response: Response, session: { token: string; user: Principal }, status = 200) {
  if (browserClient(request)) {
    response.cookie(sessionCookie, session.token, { ...cookieOptions, maxAge: 7 * 24 * 60 * 60_000 });
    response.status(status).json({ user: session.user });
  } else {
    response.status(status).json(session);
  }
}

export function clearSession(response: Response) {
  response.clearCookie(sessionCookie, cookieOptions);
}
