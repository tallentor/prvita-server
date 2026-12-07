import { createHash, createHmac, randomBytes } from 'node:crypto';
import { Algorithm, hash, verify } from '@node-rs/argon2';
import type { Request } from 'express';
import { isInspectedPrismaInstance, prisma } from '../lib/prisma.js';
import { env } from '../config/env.js';

console.info('[startup] Auth Prisma instance identity', {
  matchesInspectedInstance: isInspectedPrismaInstance(prisma),
});

export const SESSION_COOKIE = 'onephysio_session';
export const CSRF_COOKIE = 'onephysio_csrf';
export const SESSION_TTL_MS = 12 * 60 * 60 * 1000;
const argonOptions = { algorithm: Algorithm.Argon2id, memoryCost: 19456, timeCost: 2, parallelism: 1 };
const dummyHashPromise = hash(randomBytes(32).toString('hex'), argonOptions);

export function hashPassword(password: string): Promise<string> {
  return hash(password, argonOptions);
}

export type SafeUser = { id: string; email: string; role: string; status: string; displayName: string };
export type AuthContext = { sessionId: string; sessionToken: string; user: SafeUser };

export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

export function isValidEmail(email: string): boolean {
  return email.length <= 191 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

export function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

export function csrfForSession(sessionToken: string): string {
  return createHmac('sha256', sessionToken).update('onephysio-csrf-v1').digest('base64url');
}

function safeUser(user: { id: string; email: string; role: string; status: string; displayName: string }): SafeUser {
  return { id: user.id, email: user.email, role: user.role, status: user.status, displayName: user.displayName };
}

export async function authenticate(email: string, password: string, request: Request) {
  let user;
  try {
    user = await prisma.user.findUnique({ where: { email: normalizeEmail(email) } });
  } catch (error) {
    const errorRecord = typeof error === 'object' && error !== null
      ? error as { code?: unknown; constructor?: { name?: string } }
      : undefined;
    console.error('[auth] Prisma login lookup failed', {
      prismaInstanceMatchesInspection: isInspectedPrismaInstance(prisma),
      errorClass: errorRecord?.constructor?.name ?? typeof error,
      errorCode: typeof errorRecord?.code === 'string' ? errorRecord.code : undefined,
    });
    throw error;
  }
  const hashToCheck = user?.passwordHash ?? await dummyHashPromise;
  const passwordMatches = await verify(hashToCheck, password).catch(() => false);
  if (!user || !passwordMatches || !user.passwordHash || user.status !== 'ACTIVE' || user.deactivatedAt || ((user.role === 'PATIENT' || user.role === 'CONSULTANT') && !user.emailVerifiedAt) || (user.lockedUntil && user.lockedUntil > new Date())) {
    return null;
  }

  const token = randomBytes(32).toString('base64url');
  const expiresAt = new Date(Date.now() + SESSION_TTL_MS);
  const session = await prisma.authSession.create({ data: {
    userId: user.id,
    tokenHash: hashToken(token),
    expiresAt,
    ipAddress: request.ip?.slice(0, 45),
    userAgent: request.get('user-agent')?.slice(0, 512),
  } });
  await prisma.user.update({ where: { id: user.id }, data: { lastLoginAt: new Date() } });
  return { sessionId: session.id, token, expiresAt, user: safeUser(user) };
}

function getCookie(request: Request, name: string): string | null {
  const raw = request.headers.cookie;
  if (!raw) return null;
  for (const part of raw.split(';')) {
    const separator = part.indexOf('=');
    if (separator < 0 || part.slice(0, separator).trim() !== name) continue;
    try { return decodeURIComponent(part.slice(separator + 1).trim()); } catch { return null; }
  }
  return null;
}

export async function getAuthContext(request: Request): Promise<AuthContext | null> {
  const sessionToken = getCookie(request, SESSION_COOKIE);
  if (!sessionToken || !/^[A-Za-z0-9_-]{40,50}$/.test(sessionToken)) return null;
  const session = await prisma.authSession.findUnique({
    where: { tokenHash: hashToken(sessionToken) },
    include: { user: { select: {
      id: true, email: true, role: true, status: true, displayName: true, deactivatedAt: true,
    } } },
  });
  const now = new Date();
  if (!session || session.revokedAt || session.expiresAt <= now || session.user.status !== 'ACTIVE' || session.user.deactivatedAt) {
    if (session && !session.revokedAt) await prisma.authSession.update({ where: { id: session.id }, data: { revokedAt: now } });
    return null;
  }
  void prisma.authSession.update({ where: { id: session.id }, data: { lastSeenAt: now } }).catch(() => undefined);
  return { sessionId: session.id, sessionToken, user: safeUser(session.user) };
}

export function isAllowedOrigin(origin: string | undefined): boolean {
  return !!origin && origin === env.clientOrigin;
}

export function csrfMatches(sessionToken: string, submitted: string | undefined, csrfCookie: string | null): boolean {
  if (!submitted || !csrfCookie || submitted !== csrfCookie) return false;
  const expected = csrfForSession(sessionToken);
  return submitted.length === expected.length && Buffer.from(submitted).equals(Buffer.from(expected));
}

export const cookieOptions = {
  httpOnly: true,
  secure: env.nodeEnv === 'production',
  sameSite: 'lax' as const,
  path: '/api',
};

