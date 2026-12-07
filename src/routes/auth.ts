import { Router } from 'express';
import { AccountStatus, UserRole } from '@prisma/client';
import { prisma } from '../lib/prisma.js';
import { authenticate, csrfForSession, CSRF_COOKIE, cookieOptions, getAuthContext, hashPassword, hashToken, isValidEmail, normalizeEmail, SESSION_COOKIE, SESSION_TTL_MS } from '../auth/service.js';
import { requireAuth, requireCsrf, requireSameOrigin } from '../auth/middleware.js';
import { sendPatientInvitationEmail } from '../email/mailer.js';

export const authRouter = Router();
const attempts = new Map<string, { count: number; resetAt: number }>();
const MAX_ATTEMPTS = 10;
const WINDOW_MS = 15 * 60 * 1000;
const invalidInvitationMessage = 'This invitation link is invalid or has expired.';
const resendBuckets = new Map<string, number[]>();
const verificationTokenFrom = (body: unknown) => body && typeof body === 'object' && !Array.isArray(body) && typeof (body as Record<string, unknown>).token === 'string' && /^[A-Za-z0-9_-]{43}$/.test((body as Record<string, unknown>).token as string) ? (body as Record<string, string>).token : null;
const verificationRateLimit = (request: import('express').Request, response: import('express').Response, next: import('express').NextFunction) => {
  const now = Date.now(), key = request.ip ?? 'unknown', recent = (resendBuckets.get(key) ?? []).filter((at) => now - at < 60 * 60 * 1000);
  if (recent.length >= 5) { response.status(429).json({ error: 'Please wait before requesting another email.' }); return; }
  recent.push(now); resendBuckets.set(key, recent); next();
};
function invitationRoleAllowed(role: UserRole) { return role === UserRole.PATIENT || role === UserRole.CONSULTANT; }

function invitationTokenFrom(body: unknown): string | null {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return null;
  const token = (body as Record<string, unknown>).token;
  return typeof token === 'string' && /^[A-Za-z0-9_-]{43}$/.test(token) ? token : null;
}

class InvalidInvitationError extends Error {}

function loginRateLimit(request: import('express').Request, response: import('express').Response, next: import('express').NextFunction) {
  const now = Date.now();
  if (attempts.size > 5000) {
    for (const [address, bucket] of attempts) if (bucket.resetAt <= now) attempts.delete(address);
  }
  const key = request.ip ?? 'unknown';
  const current = attempts.get(key);
  if (!current || current.resetAt <= now) {
    attempts.set(key, { count: 1, resetAt: now + WINDOW_MS });
    next();
    return;
  }
  current.count += 1;
  if (current.count > MAX_ATTEMPTS) {
    response.setHeader('Retry-After', Math.ceil((current.resetAt - now) / 1000));
    response.status(429).json({ error: 'Too many login attempts. Please try again later.' });
    return;
  }
  next();
}

authRouter.post('/login', requireSameOrigin, loginRateLimit, async (request, response, next) => {
  try {
    const body: unknown = request.body;
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      response.status(400).json({ error: 'Email and password are required' });
      return;
    }
    const { email, password } = body as Record<string, unknown>;
    if (typeof email !== 'string' || typeof password !== 'string' || password.length < 1 || Buffer.byteLength(password, 'utf8') > 1024) {
      response.status(400).json({ error: 'Email and password are required' });
      return;
    }
    const normalizedEmail = normalizeEmail(email);
    if (!isValidEmail(normalizedEmail)) {
      response.status(400).json({ error: 'Enter a valid email and password' });
      return;
    }
    const result = await authenticate(normalizedEmail, password, request);
    if (!result) {
      response.status(401).json({ error: 'Invalid email or password' });
      return;
    }
    const csrfToken = csrfForSession(result.token);
    response.cookie(SESSION_COOKIE, result.token, { ...cookieOptions, maxAge: SESSION_TTL_MS });
    response.cookie(CSRF_COOKIE, csrfToken, { ...cookieOptions, httpOnly: false, maxAge: SESSION_TTL_MS });
    response.status(200).json({ user: result.user, csrfToken });
  } catch (error) { next(error); }
});

authRouter.post('/validate-invitation', async (request, response, next) => {
  try {
    const token = invitationTokenFrom(request.body);
    if (!token) { response.status(400).json({ error: invalidInvitationMessage }); return; }
    const invitation = await prisma.patientInvitation.findUnique({
      where: { tokenHash: hashToken(token) },
      select: { expiresAt: true, usedAt: true, revokedAt: true, user: { select: { role: true, status: true, deactivatedAt: true, emailVerifiedAt: true } } },
    });
    if (!invitation || invitation.usedAt || invitation.revokedAt || invitation.expiresAt <= new Date() || !invitationRoleAllowed(invitation.user.role) || invitation.user.status !== AccountStatus.INVITED || invitation.user.deactivatedAt) {
      response.status(400).json({ error: invalidInvitationMessage }); return;
    }
    if (!invitation.user.emailVerifiedAt) { response.status(403).json({ error: 'Verify your email before setting a password.' }); return; }
    response.status(200).json({ valid: true, expiresAt: invitation.expiresAt });
  } catch (error) { next(error); }
});

authRouter.post('/accept-invitation', async (request, response, next) => {
  try {
    const token = invitationTokenFrom(request.body);
    const body = request.body as Record<string, unknown> | null;
    const password = body && typeof body.password === 'string' ? body.password : null;
    const confirmation = body && typeof body.confirmPassword === 'string' ? body.confirmPassword : null;
    if (!token) { response.status(400).json({ error: invalidInvitationMessage }); return; }
    if (password === null || confirmation === null || password !== confirmation || Buffer.byteLength(password, 'utf8') < 12 || Buffer.byteLength(password, 'utf8') > 1024) {
      response.status(400).json({ error: 'Passwords must match and contain between 12 and 1024 UTF-8 bytes.' }); return;
    }
    const initialInvitation = await prisma.patientInvitation.findUnique({
      where: { tokenHash: hashToken(token) },
      select: { expiresAt: true, usedAt: true, revokedAt: true, user: { select: { role: true, status: true, deactivatedAt: true, emailVerifiedAt: true } } },
    });
    if (!initialInvitation || initialInvitation.usedAt || initialInvitation.revokedAt || initialInvitation.expiresAt <= new Date() || !invitationRoleAllowed(initialInvitation.user.role) || initialInvitation.user.status !== AccountStatus.INVITED || initialInvitation.user.deactivatedAt) {
      response.status(400).json({ error: invalidInvitationMessage }); return;
    }
    if (!initialInvitation.user.emailVerifiedAt) { response.status(403).json({ error: 'Verify your email before setting a password.' }); return; }
    const passwordHash = await hashPassword(password);
    const now = new Date();
    try {
      await prisma.$transaction(async (transaction) => {
        const invitation = await transaction.patientInvitation.findUnique({
          where: { tokenHash: hashToken(token) },
          select: { id: true, userId: true, expiresAt: true, usedAt: true, revokedAt: true, user: { select: { role: true, status: true, deactivatedAt: true } } },
        });
        if (!invitation || invitation.usedAt || invitation.revokedAt || invitation.expiresAt <= now || !invitationRoleAllowed(invitation.user.role) || invitation.user.status !== AccountStatus.INVITED || invitation.user.deactivatedAt) throw new InvalidInvitationError();
        await transaction.$queryRaw<Array<{ id: string }>>`SELECT id FROM users WHERE id = ${invitation.userId} FOR UPDATE`;
        const currentUser = await transaction.user.findFirst({
          where: { id: invitation.userId, role: invitation.user.role, status: AccountStatus.INVITED, deactivatedAt: null },
          select: { id: true },
        });
        if (!currentUser) throw new InvalidInvitationError();
        const consumed = await transaction.patientInvitation.updateMany({
          where: { id: invitation.id, usedAt: null, revokedAt: null, expiresAt: { gt: now } },
          data: { usedAt: now },
        });
        if (consumed.count !== 1) throw new InvalidInvitationError();
        const activated = await transaction.user.updateMany({
          where: { id: invitation.userId, role: invitation.user.role, status: AccountStatus.INVITED, deactivatedAt: null },
          data: { passwordHash, status: AccountStatus.ACTIVE, passwordChangedAt: now, emailVerifiedAt: now },
        });
        if (activated.count !== 1) throw new InvalidInvitationError();
        await transaction.auditLog.create({ data: {
          actorId: invitation.userId, subjectPatientId: invitation.user.role === UserRole.PATIENT ? invitation.userId : null, action: `${invitation.user.role}_INVITATION_ACCEPTED`,
          targetType: 'USER', targetId: invitation.userId,
          ipAddress: request.ip?.slice(0, 45) ?? null,
          userAgent: request.get('user-agent')?.slice(0, 512) ?? null,
          details: { status: AccountStatus.ACTIVE },
        } });
      });
    } catch (error) {
      if (error instanceof InvalidInvitationError) { response.status(400).json({ error: invalidInvitationMessage }); return; }
      throw error;
    }
    response.status(200).json({ message: 'Your password is set. You can now sign in.' });
  } catch (error) { next(error); }
});

authRouter.post('/verify-email', async (request, response, next) => {
  try {
    const token = verificationTokenFrom(request.body);
    if (!token) { response.status(400).json({ error: 'This verification link is invalid or has expired.' }); return; }
    const now = new Date();
    const verified = await prisma.$transaction(async (tx) => {
      const record = await tx.emailVerificationToken.findUnique({ where: { tokenHash: hashToken(token) }, select: { id: true, userId: true, expiresAt: true, usedAt: true } });
      if (!record || record.expiresAt <= now) return false;
      if (record.usedAt) {
        // A retry after a successful consume is safe: it confirms the completed
        // result without making the bearer token usable for another action.
        const existing = await tx.user.findFirst({ where: { id: record.userId, emailVerifiedAt: { not: null } }, select: { id: true } });
        return !!existing;
      }
      const used = await tx.emailVerificationToken.updateMany({ where: { id: record.id, usedAt: null, expiresAt: { gt: now } }, data: { usedAt: now } });
      if (used.count !== 1) {
        const existing = await tx.user.findFirst({ where: { id: record.userId, emailVerifiedAt: { not: null } }, select: { id: true } });
        return !!existing;
      }
      const updated = await tx.user.updateMany({ where: { id: record.userId, role: { in: [UserRole.PATIENT, UserRole.CONSULTANT] }, status: AccountStatus.INVITED, deactivatedAt: null, emailVerifiedAt: null }, data: { emailVerifiedAt: now } });
      return updated.count === 1;
    });
    if (!verified) { response.status(400).json({ error: 'This verification link is invalid or has expired.' }); return; }
    response.json({ verified: true });
  } catch (error) { next(error); }
});

authRouter.post('/resend-verification', verificationRateLimit, async (request, response, next) => {
  try {
    const email = request.body && typeof request.body === 'object' && typeof request.body.email === 'string' ? normalizeEmail(request.body.email) : '';
    if (isValidEmail(email)) {
      const user = await prisma.user.findFirst({ where: { email, role: { in: [UserRole.PATIENT, UserRole.CONSULTANT] }, status: AccountStatus.INVITED, deactivatedAt: null, emailVerifiedAt: null }, select: { id: true, email: true, displayName: true, role: true } });
      if (user) {
        const { issuePatientInvitation } = await import('../auth/invitations.js');
        const issued = await prisma.$transaction((tx) => issuePatientInvitation(tx, user.id));
        try { await sendPatientInvitationEmail({ email: user.email, displayName: user.displayName, token: issued.token, expiresAt: issued.expiresAt, role: user.role === UserRole.CONSULTANT ? 'CONSULTANT' : 'PATIENT' }); }
        catch { await prisma.patientInvitation.updateMany({ where: { id: issued.id, usedAt: null, revokedAt: null }, data: { revokedAt: new Date() } }).catch(() => undefined); }
      }
    }
    response.json({ message: 'If an unverified invited account matches that email, a verification email has been sent.' });
  } catch (error) { next(error); }
});

authRouter.post('/logout', requireSameOrigin, requireAuth, requireCsrf, async (request, response, next) => {
  try {
    await prisma.authSession.update({ where: { id: request.auth!.sessionId }, data: { revokedAt: new Date() } });
    response.clearCookie(SESSION_COOKIE, cookieOptions);
    response.clearCookie(CSRF_COOKIE, { ...cookieOptions, httpOnly: false });
    response.status(204).end();
  } catch (error) { next(error); }
});

authRouter.get('/me', async (request, response, next) => {
  try {
    const auth = await getAuthContext(request);
    if (!auth) {
      response.clearCookie(SESSION_COOKIE, cookieOptions);
      response.clearCookie(CSRF_COOKIE, { ...cookieOptions, httpOnly: false });
      response.status(401).json({ error: 'Authentication required' });
      return;
    }
    const csrfToken = csrfForSession(auth.sessionToken);
    response.cookie(CSRF_COOKIE, csrfToken, { ...cookieOptions, httpOnly: false, maxAge: Math.max(0, SESSION_TTL_MS) });
    response.status(200).json({ user: auth.user, csrfToken });
  } catch (error) { next(error); }
});
