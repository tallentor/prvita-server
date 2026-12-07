import { createTransport } from 'nodemailer';
import { randomBytes } from 'node:crypto';
import { env } from '../config/env.js';
import { hashToken } from '../auth/service.js';
import { prisma } from '../lib/prisma.js';

const escapeHtml = (value: string) => value.replace(/[&<>"']/g, (character) => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
}[character]!));

function getTransport() {
  const { host, port, secure, user, password, from } = env.smtp;
  if (!host || !from || (!!user !== !!password)) throw new Error('Invitation email delivery is not configured.');
  return {
    transporter: createTransport({ host, port, secure, ...(!secure ? { requireTLS: true } : {}), ...(user ? { auth: { user, pass: password } } : {}) }),
    from,
  };
}

export async function sendPatientInvitationEmail(input: { email: string; displayName: string; token: string; expiresAt: Date; role?: 'PATIENT' | 'CONSULTANT' }) {
  const { transporter, from } = getTransport();
  // A URL fragment keeps the bearer token out of HTTP access logs and referrers.
  const verificationToken = randomBytes(32).toString('base64url');
  const verificationExpiresAt = new Date(Date.now() + env.emailVerificationExpiresInHours * 60 * 60 * 1000);
  const account = await prisma.user.findUnique({ where: { email: input.email }, select: { id: true } });
  if (!account) throw new Error('Invitation account was not found.');
  await prisma.$transaction(async (tx) => {
    await tx.emailVerificationToken.updateMany({ where: { userId: account.id, usedAt: null }, data: { usedAt: new Date() } });
    await tx.emailVerificationToken.create({ data: { userId: account.id, tokenHash: hashToken(verificationToken), expiresAt: verificationExpiresAt } });
  });
  const query = new URLSearchParams({ token: verificationToken, invitation: input.token });
  const link = `${env.appBaseUrl}${env.emailVerificationPath}#${query.toString()}`;
  const name = escapeHtml(input.displayName);
  const expiry = input.expiresAt.toLocaleString('en', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'UTC' }) + ' UTC';
  await transporter.sendMail({
    from,
    to: input.email,
    subject: `Verify your Prvita ${input.role === 'CONSULTANT' ? 'consultant' : 'patient'} account`,
    text: `Hello ${input.displayName},\n\nYour care team invited you to Prvita. Verify your email and continue to password setup using this secure link:\n${link}\n\nVerification expires in ${env.emailVerificationExpiresInHours} hours. Your password setup invitation expires ${expiry}. If you did not expect this email, you can ignore it.\n\nPrvita`,
    html: `<!doctype html><html><body style="margin:0;background:#f6f8f7;font-family:Arial,sans-serif;color:#203735"><table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="padding:36px 12px"><tr><td align="center"><table role="presentation" width="560" cellspacing="0" cellpadding="0" style="max-width:560px;background:#fff;border:1px solid #e5ebe8;border-radius:14px;padding:36px"><tr><td><p style="margin:0 0 26px;color:#367261;font-size:18px;font-weight:bold">prvita<span style="color:#9fbd65">.</span></p><h1 style="font-size:26px;font-weight:600;margin:0 0 14px">Verify your email</h1><p style="font-size:16px;line-height:1.6">Hello ${name}, verify your email to continue setting up your Prvita account.</p><p style="margin:28px 0"><a href="${escapeHtml(link)}" style="display:inline-block;background:#367261;color:#fff;text-decoration:none;padding:14px 20px;border-radius:7px;font-weight:bold">Verify email and continue</a></p><p style="font-size:14px;line-height:1.6;color:#50635d">Verification expires in ${env.emailVerificationExpiresInHours} hours. If you did not expect this email, you can ignore it.</p><hr style="border:0;border-top:1px solid #e5ebe8;margin:28px 0"><p style="font-size:12px;line-height:1.6;color:#637169">This personal link can only be used once.</p></td></tr></table></td></tr></table></body></html>`,
  });
}
