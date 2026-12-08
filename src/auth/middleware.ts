import type { NextFunction, Request, Response } from 'express';
import { CSRF_COOKIE, csrfMatches, getAuthContext, isAllowedOrigin, type AuthContext } from './service.js';

declare global {
  namespace Express {
    interface Request { auth?: AuthContext }
  }
}

export async function requireAuth(request: Request, response: Response, next: NextFunction) {
  try {
    const auth = await getAuthContext(request);
    if (!auth) {
      response.status(401).json({ error: 'Authentication required' });
      return;
    }
    request.auth = auth;
    next();
  } catch (error) { next(error); }
}

export function requireSameOrigin(request: Request, response: Response, next: NextFunction) {
  if (!isAllowedOrigin(request.get('origin'))) {
    response.status(403).json({ error: 'Request origin is not allowed' });
    return;
  }
  next();
}

export function requirePhysiotherapist(request: Request, response: Response, next: NextFunction) {
  if (request.auth?.user.role !== 'PHYSIOTHERAPIST') {
    response.status(403).json({ error: 'Physiotherapist access required' });
    return;
  }
  next();
}

export function requirePatient(request: Request, response: Response, next: NextFunction) {
  if (request.auth?.user.role !== 'PATIENT') {
    response.status(403).json({ error: 'Patient access required' });
    return;
  }
  next();
}

export function requireCsrf(request: Request, response: Response, next: NextFunction) {
  const token = request.get('x-csrf-token');
  const cookie = request.headers.cookie?.split(';').map((part) => part.trim()).find((part) => part.startsWith(`${CSRF_COOKIE}=`))?.slice(CSRF_COOKIE.length + 1) ?? null;
  if (!request.auth || !csrfMatches(request.auth.sessionToken, token, cookie)) {
    response.status(403).json({ error: 'CSRF validation failed' });
    return;
  }
  next();
}
