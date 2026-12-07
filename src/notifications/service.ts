import { AccountStatus, AssignmentStatus, NotificationType, Prisma, UserRole } from '@prisma/client';

export type NotificationEvent = {
  sourceType: string;
  sourceId: string;
  type: NotificationType;
  title: string;
  body: string;
  patientId?: string;
  resourceType?: string;
  resourceId?: string;
};

export async function notifyUsers(tx: Prisma.TransactionClient, userIds: string[], event: NotificationEvent) {
  const recipients = [...new Set(userIds)];
  if (!recipients.length) return;
  await tx.notification.createMany({
    data: recipients.map((userId) => ({
      userId,
      patientId: event.patientId ?? null,
      sourceType: event.sourceType,
      sourceId: event.sourceId,
      resourceType: event.resourceType ?? null,
      resourceId: event.resourceId ?? null,
      type: event.type,
      title: event.title,
      body: event.body,
    })),
    skipDuplicates: true,
  });
}

export async function notifyPhysiotherapists(tx: Prisma.TransactionClient, event: NotificationEvent) {
  const users = await tx.user.findMany({ where: { role: UserRole.PHYSIOTHERAPIST, status: AccountStatus.ACTIVE, deactivatedAt: null }, select: { id: true } });
  await notifyUsers(tx, users.map(({ id }) => id), event);
}

export async function notifyPatientCareTeam(tx: Prisma.TransactionClient, patientId: string, event: Omit<NotificationEvent, 'patientId'>) {
  const [physiotherapists, consultants] = await Promise.all([
    tx.user.findMany({ where: { role: UserRole.PHYSIOTHERAPIST, status: AccountStatus.ACTIVE, deactivatedAt: null }, select: { id: true } }),
    tx.consultantPatientAssignment.findMany({ where: { patientId, status: AssignmentStatus.ACTIVE, consultant: { status: AccountStatus.ACTIVE, deactivatedAt: null } }, select: { consultantId: true } }),
  ]);
  await notifyUsers(tx, [...physiotherapists.map(({ id }) => id), ...consultants.map(({ consultantId }) => consultantId)], { ...event, patientId });
}
