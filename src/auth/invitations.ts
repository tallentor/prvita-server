import { randomBytes } from 'node:crypto';
import type { Prisma } from '@prisma/client';
import { hashToken } from './service.js';

export const PATIENT_INVITATION_TTL_MS = 24 * 60 * 60 * 1000;

export async function issuePatientInvitation(transaction: Prisma.TransactionClient, userId: string) {
  // Serialize concurrent resend requests on the owning account row so only
  // the latest issued invitation remains outstanding.
  await transaction.$queryRaw<Array<{ id: string }>>`SELECT id FROM users WHERE id = ${userId} FOR UPDATE`;
  const token = randomBytes(32).toString('base64url');
  const expiresAt = new Date(Date.now() + PATIENT_INVITATION_TTL_MS);
  await transaction.patientInvitation.updateMany({
    where: { userId, usedAt: null, revokedAt: null },
    data: { revokedAt: new Date() },
  });
  const invitation = await transaction.patientInvitation.create({
    data: { userId, tokenHash: hashToken(token), expiresAt },
    select: { id: true },
  });
  return { id: invitation.id, token, expiresAt };
}
