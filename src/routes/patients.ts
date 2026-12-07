import { AccountStatus, AssignmentStatus, NotificationType, Prisma, UserRole } from '@prisma/client';
import { Router, type Request } from 'express';
import { isValidEmail, normalizeEmail } from '../auth/service.js';
import { requireAuth, requireCsrf, requirePhysiotherapist, requireSameOrigin } from '../auth/middleware.js';
import { prisma } from '../lib/prisma.js';
import { notifyPatientCareTeam, notifyPhysiotherapists } from '../notifications/service.js';
import { issuePatientInvitation } from '../auth/invitations.js';
import { sendPatientInvitationEmail } from '../email/mailer.js';

export const patientsRouter = Router();
patientsRouter.use(requireAuth, requirePhysiotherapist);

const statuses = Object.values(AccountStatus);
const editableFields = new Set([
  'displayName', 'email', 'phone', 'dateOfBirth', 'preferredName', 'gender', 'addressLine1',
  'addressLine2', 'city', 'emergencyContactName', 'emergencyContactPhone',
]);
const nullableTextLimits: Record<string, number> = {
  phone: 32, preferredName: 120, gender: 80, addressLine1: 191, addressLine2: 191,
  city: 120, emergencyContactName: 160, emergencyContactPhone: 32,
};
type PatientInput = {
  displayName?: string;
  email?: string;
  phone?: string | null;
  dateOfBirth?: string | null;
  preferredName?: string | null;
  gender?: string | null;
  addressLine1?: string | null;
  addressLine2?: string | null;
  city?: string | null;
  emergencyContactName?: string | null;
  emergencyContactPhone?: string | null;
};

class InputError extends Error {
  constructor(message: string, public readonly fields: Record<string, string> = {}) { super(message); }
}
class ConflictError extends Error {}

function parsePatientInput(value: unknown, partial: boolean): PatientInput {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new InputError('Enter valid patient details.');
  const raw = value as Record<string, unknown>;
  const unknownFields = Object.keys(raw).filter((key) => !editableFields.has(key));
  if (unknownFields.length) throw new InputError('The request contains unsupported fields.');
  const result: PatientInput = {};
  const fields: Record<string, string> = {};

  if (!partial || Object.hasOwn(raw, 'displayName')) {
    if (typeof raw.displayName !== 'string') fields.displayName = 'Enter the patient name.';
    else {
      const displayName = raw.displayName.trim();
      if (!displayName || displayName.length > 160) fields.displayName = 'Name must be between 1 and 160 characters.';
      else result.displayName = displayName;
    }
  }
  if (!partial || Object.hasOwn(raw, 'email')) {
    if (typeof raw.email !== 'string') fields.email = 'Enter an email address.';
    else {
      const email = normalizeEmail(raw.email);
      if (!isValidEmail(email)) fields.email = 'Enter a valid email address.';
      else result.email = email;
    }
  }

  for (const [field, limit] of Object.entries(nullableTextLimits)) {
    if (!Object.hasOwn(raw, field)) continue;
    const input = raw[field];
    if (input !== null && typeof input !== 'string') {
      fields[field] = 'Enter text or leave this field blank.';
      continue;
    }
    const text = typeof input === 'string' ? input.trim() : '';
    if (text.length > limit) fields[field] = `Use no more than ${limit} characters.`;
    else (result as Record<string, unknown>)[field] = text || null;
  }

  if (Object.hasOwn(raw, 'dateOfBirth')) {
    const input = raw.dateOfBirth;
    if (input !== null && typeof input !== 'string') fields.dateOfBirth = 'Enter a valid date.';
    else if (input === null || input === '') result.dateOfBirth = null;
    else if (!/^\d{4}-\d{2}-\d{2}$/.test(input as string)) fields.dateOfBirth = 'Enter a valid date.';
    else {
      const parsed = new Date(`${input}T00:00:00.000Z`);
      if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== input) fields.dateOfBirth = 'Enter a valid date.';
      else if (parsed.getTime() > Date.now()) fields.dateOfBirth = 'Date of birth cannot be in the future.';
      else result.dateOfBirth = input;
    }
  }

  if (Object.keys(fields).length) throw new InputError('Check the highlighted patient details.', fields);
  return result;
}

function isUuid(value: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
}

function requestAuditData(request: Request) {
  return {
    actorId: request.auth!.user.id,
    ipAddress: request.ip?.slice(0, 45) ?? null,
    userAgent: request.get('user-agent')?.slice(0, 512) ?? null,
  };
}

function isUniqueConstraint(error: unknown): boolean {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002';
}

const patientListSelect = {
  id: true, displayName: true, email: true, phone: true, status: true, createdAt: true,
  patientProfile: { select: { preferredName: true } },
} satisfies Prisma.UserSelect;

patientsRouter.get('/', async (request, response, next) => {
  try {
    if (request.query.search !== undefined && typeof request.query.search !== 'string') throw new InputError('Search must be a single text value.');
    if (request.query.status !== undefined && typeof request.query.status !== 'string') throw new InputError('Status must be a single value.');
    if (request.query.page !== undefined && typeof request.query.page !== 'string') throw new InputError('Page must be a single positive integer.');
    if (request.query.pageSize !== undefined && typeof request.query.pageSize !== 'string') throw new InputError('Page size must be a single positive integer.');
    const query = typeof request.query.search === 'string' ? request.query.search.trim() : '';
    if (query.length > 120) throw new InputError('Search must be 120 characters or fewer.');
    const page = request.query.page === undefined ? 1 : Number(request.query.page);
    const pageSize = request.query.pageSize === undefined ? 10 : Number(request.query.pageSize);
    if (!Number.isInteger(page) || page < 1 || page > 1_000_000) throw new InputError('Page must be a positive integer.');
    if (!Number.isInteger(pageSize) || pageSize < 1 || pageSize > 100) throw new InputError('Page size must be between 1 and 100.');
    const statusValue = typeof request.query.status === 'string' ? request.query.status : 'ALL';
    if (statusValue !== 'ALL' && !statuses.includes(statusValue as AccountStatus)) throw new InputError('Choose a valid account status.');

    const where: Prisma.UserWhereInput = {
      role: UserRole.PATIENT,
      ...(statusValue !== 'ALL' ? { status: statusValue as AccountStatus } : {}),
      ...(query ? { OR: [
        { displayName: { contains: query } },
        { email: { contains: query } },
        { phone: { contains: query } },
      ] } : {}),
    };
    const [items, total] = await prisma.$transaction([
      prisma.user.findMany({ where, select: patientListSelect, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], skip: (page - 1) * pageSize, take: pageSize }),
      prisma.user.count({ where }),
    ]);
    response.status(200).json({ items, total, page, pageSize, totalPages: Math.ceil(total / pageSize) });
  } catch (error) {
    if (error instanceof InputError) { response.status(400).json({ error: error.message }); return; }
    next(error);
  }
});

patientsRouter.post('/', requireSameOrigin, requireCsrf, async (request, response, next) => {
  try {
    const input = parsePatientInput(request.body, false);
    const { displayName, email, dateOfBirth, ...profileFields } = input;
    const { patient, invitation } = await prisma.$transaction(async (transaction) => {
      const created = await transaction.user.create({
        data: {
          displayName: displayName!, email: email!, role: UserRole.PATIENT,
          status: AccountStatus.INVITED, passwordHash: null, phone: profileFields.phone ?? null,
          patientProfile: { create: {
            ...(dateOfBirth ? { dateOfBirth: new Date(`${dateOfBirth}T00:00:00.000Z`) } : {}),
            preferredName: profileFields.preferredName ?? null, gender: profileFields.gender ?? null,
            addressLine1: profileFields.addressLine1 ?? null, addressLine2: profileFields.addressLine2 ?? null,
            city: profileFields.city ?? null, emergencyContactName: profileFields.emergencyContactName ?? null,
            emergencyContactPhone: profileFields.emergencyContactPhone ?? null,
          } },
        },
        select: patientListSelect,
      });
      await transaction.auditLog.create({ data: {
        ...requestAuditData(request), subjectPatientId: created.id, action: 'PATIENT_CREATED',
        targetType: 'USER', targetId: created.id, details: { role: UserRole.PATIENT, status: AccountStatus.INVITED },
      } });
      await notifyPhysiotherapists(transaction, { sourceType: 'PATIENT_CREATED', sourceId: created.id, type: NotificationType.ACCOUNT_UPDATE, title: 'New patient created', body: 'A patient account was added to Prvita.', patientId: created.id, resourceType: 'PATIENT', resourceId: created.id });
      const invitation = await issuePatientInvitation(transaction, created.id);
      return { patient: created, invitation };
    });
    let invitationSent = true;
    try {
      await sendPatientInvitationEmail({ email: patient.email, displayName: patient.displayName, token: invitation.token, expiresAt: invitation.expiresAt });
    } catch {
      invitationSent = false;
      await prisma.patientInvitation.updateMany({ where: { id: invitation.id, usedAt: null, revokedAt: null }, data: { revokedAt: new Date() } }).catch(() => undefined);
      console.error('Patient invitation email delivery failed.');
    }
    response.status(201).json({ patient, invitationSent });
  } catch (error) {
    if (error instanceof InputError) { response.status(400).json({ error: error.message, fields: error.fields }); return; }
    if (isUniqueConstraint(error)) { response.status(409).json({ error: 'An account already uses that email address.' }); return; }
    next(error);
  }
});

patientsRouter.post('/:id/invitation', requireSameOrigin, requireCsrf, async (request, response, next) => {
  try {
    const id = request.params.id;
    if (typeof id !== 'string' || !isUuid(id)) { response.status(400).json({ error: 'Invalid patient ID.' }); return; }
    const issued = await prisma.$transaction(async (transaction) => {
      await transaction.$queryRaw<Array<{ id: string }>>`SELECT id FROM users WHERE id = ${id} AND role = 'PATIENT' FOR UPDATE`;
      const patient = await transaction.user.findFirst({
        where: { id, role: UserRole.PATIENT, status: AccountStatus.INVITED, deactivatedAt: null },
        select: { id: true, email: true, displayName: true },
      });
      if (!patient) return null;
      const invitation = await issuePatientInvitation(transaction, patient.id);
      await transaction.auditLog.create({ data: {
        ...requestAuditData(request), subjectPatientId: patient.id, action: 'PATIENT_INVITATION_RESENT',
        targetType: 'USER', targetId: patient.id, details: { expiresAt: invitation.expiresAt.toISOString() },
      } });
      return { patient, invitation };
    });
    if (!issued) { response.status(404).json({ error: 'An invited patient account was not found.' }); return; }
    let invitationSent = true;
    try {
      await sendPatientInvitationEmail({ email: issued.patient.email, displayName: issued.patient.displayName, token: issued.invitation.token, expiresAt: issued.invitation.expiresAt });
    } catch {
      invitationSent = false;
      await prisma.patientInvitation.updateMany({ where: { id: issued.invitation.id, usedAt: null, revokedAt: null }, data: { revokedAt: new Date() } }).catch(() => undefined);
      console.error('Patient invitation email delivery failed.');
    }
    response.status(invitationSent ? 200 : 503).json({ invitationSent, ...(invitationSent ? {} : { error: 'The invitation email could not be sent. Please try again.' }) });
  } catch (error) { next(error); }
});

patientsRouter.get('/:id', async (request, response, next) => {
  try {
    const id = request.params.id;
    if (typeof id !== 'string' || !isUuid(id)) { response.status(400).json({ error: 'Invalid patient ID.' }); return; }
    const patient = await prisma.user.findFirst({
      where: { id, role: UserRole.PATIENT },
      select: {
        id: true, displayName: true, email: true, phone: true, status: true,
        createdAt: true, updatedAt: true, deactivatedAt: true,
        patientProfile: { select: {
          dateOfBirth: true, preferredName: true, gender: true, addressLine1: true, addressLine2: true,
          city: true, emergencyContactName: true, emergencyContactPhone: true, createdAt: true,
        } },
        assignmentsAsPatient: {
          where: { status: AssignmentStatus.ACTIVE }, orderBy: { assignedAt: 'desc' },
          select: { id: true, assignedAt: true, consultant: { select: {
            id: true, displayName: true, email: true, status: true,
            consultantProfile: { select: { professionalTitle: true, specialty: true } },
          } } },
        },
        assessmentsForPatient: {
          orderBy: [{ assessmentDate: 'desc' }, { createdAt: 'desc' }], take: 5,
          select: { id: true, title: true, assessmentDate: true, status: true, painScore: true, updatedAt: true },
        },
        progressReportsForPatient: {
          orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: 5,
          select: { id: true, title: true, reportingPeriodStart: true, reportingPeriodEnd: true, status: true, createdAt: true, updatedAt: true },
        },
        exercisePlansForPatient: {
          orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: 5,
          select: { id: true, title: true, status: true, startsOn: true, endsOn: true, createdAt: true, _count: { select: { exercises: true } } },
        },
      },
    });
    if (!patient) { response.status(404).json({ error: 'Patient not found.' }); return; }
    response.status(200).json({ patient });
  } catch (error) { next(error); }
});

patientsRouter.patch('/:id', requireSameOrigin, requireCsrf, async (request, response, next) => {
  try {
    const id = request.params.id;
    if (typeof id !== 'string' || !isUuid(id)) { response.status(400).json({ error: 'Invalid patient ID.' }); return; }
    const input = parsePatientInput(request.body, true);
    if (!Object.keys(input).length) { response.status(400).json({ error: 'Enter at least one field to update.' }); return; }
    const updated = await prisma.$transaction(async (transaction) => {
      const existing = await transaction.user.findFirst({ where: { id, role: UserRole.PATIENT }, include: { patientProfile: true } });
      if (!existing) return null;
      if (existing.status === AccountStatus.DEACTIVATED) throw new ConflictError('Deactivated patient records cannot be edited.');

      const userData: Prisma.UserUpdateInput = {};
      const profileData: Prisma.PatientProfileUpdateWithoutUserInput = {};
      const changedFields: string[] = [];
      if (input.displayName !== undefined && input.displayName !== existing.displayName) { userData.displayName = input.displayName; changedFields.push('displayName'); }
      if (input.email !== undefined && input.email !== existing.email) { userData.email = input.email; changedFields.push('email'); }
      if (input.phone !== undefined && input.phone !== existing.phone) { userData.phone = input.phone; changedFields.push('phone'); }

      const profileValues = [
        ['dateOfBirth', input.dateOfBirth === undefined ? undefined : input.dateOfBirth ? new Date(`${input.dateOfBirth}T00:00:00.000Z`) : null, existing.patientProfile?.dateOfBirth],
        ['preferredName', input.preferredName, existing.patientProfile?.preferredName],
        ['gender', input.gender, existing.patientProfile?.gender],
        ['addressLine1', input.addressLine1, existing.patientProfile?.addressLine1],
        ['addressLine2', input.addressLine2, existing.patientProfile?.addressLine2],
        ['city', input.city, existing.patientProfile?.city],
        ['emergencyContactName', input.emergencyContactName, existing.patientProfile?.emergencyContactName],
        ['emergencyContactPhone', input.emergencyContactPhone, existing.patientProfile?.emergencyContactPhone],
      ] as const;
      for (const [field, value, current] of profileValues) {
        if (value === undefined) continue;
        const normalizedCurrent = field === 'dateOfBirth' && current instanceof Date ? current.toISOString().slice(0, 10) : current ?? null;
        const normalizedValue = field === 'dateOfBirth' && value instanceof Date ? value.toISOString().slice(0, 10) : value;
        if (normalizedValue !== normalizedCurrent) {
          (profileData as Record<string, unknown>)[field] = value;
          changedFields.push(field);
        }
      }
      if (Object.keys(userData).length) await transaction.user.update({ where: { id }, data: userData });
      if (input.email !== undefined && input.email !== existing.email && existing.status === AccountStatus.INVITED) {
        await transaction.patientInvitation.updateMany({ where: { userId: id, usedAt: null, revokedAt: null }, data: { revokedAt: new Date() } });
      }
      if (Object.keys(profileData).length) {
        await transaction.patientProfile.upsert({
          where: { userId: id },
          create: { ...(profileData as Prisma.PatientProfileUncheckedCreateInput), userId: id },
          update: profileData,
        });
      }
      if (changedFields.length) await transaction.auditLog.create({ data: {
        ...requestAuditData(request), subjectPatientId: id, action: 'PATIENT_UPDATED',
        targetType: 'USER', targetId: id, details: { changedFields },
      } });
      if (changedFields.length) await notifyPatientCareTeam(transaction, id, { sourceType: 'IMPORTANT_PATIENT_UPDATE', sourceId: `${id}:${Date.now()}`, type: NotificationType.CLINICAL_UPDATE, title: 'Important patient update', body: 'Patient information was updated.', resourceType: 'PATIENT', resourceId: id });
      return transaction.user.findFirst({ where: { id, role: UserRole.PATIENT }, select: patientListSelect });
    });
    if (!updated) { response.status(404).json({ error: 'Patient not found.' }); return; }
    response.status(200).json({ patient: updated });
  } catch (error) {
    if (error instanceof InputError) { response.status(400).json({ error: error.message }); return; }
    if (error instanceof ConflictError) { response.status(409).json({ error: error.message }); return; }
    if (isUniqueConstraint(error)) { response.status(409).json({ error: 'An account already uses that email address.' }); return; }
    next(error);
  }
});

patientsRouter.post('/:id/deactivate', requireSameOrigin, requireCsrf, async (request, response, next) => {
  try {
    const id = request.params.id;
    if (typeof id !== 'string' || !isUuid(id)) { response.status(400).json({ error: 'Invalid patient ID.' }); return; }
    const result = await prisma.$transaction(async (transaction) => {
      const patient = await transaction.user.findFirst({ where: { id, role: UserRole.PATIENT }, select: { id: true, status: true } });
      if (!patient) return null;
      if (patient.status === AccountStatus.DEACTIVATED) return { alreadyDeactivated: true };
      const now = new Date();
      const deactivated = await transaction.user.updateMany({
        where: { id, role: UserRole.PATIENT, status: { not: AccountStatus.DEACTIVATED } },
        data: { status: AccountStatus.DEACTIVATED, deactivatedAt: now },
      });
      if (deactivated.count === 0) return { alreadyDeactivated: true };
      const revoked = await transaction.authSession.updateMany({ where: { userId: id, revokedAt: null }, data: { revokedAt: now } });
      const revokedInvitations = await transaction.patientInvitation.updateMany({ where: { userId: id, usedAt: null, revokedAt: null }, data: { revokedAt: now } });
      await transaction.auditLog.create({ data: {
        ...requestAuditData(request), subjectPatientId: id, action: 'PATIENT_DEACTIVATED',
        targetType: 'USER', targetId: id,
        details: { previousStatus: patient.status, revokedSessions: revoked.count, revokedInvitations: revokedInvitations.count },
      } });
      return { alreadyDeactivated: false };
    });
    if (!result) { response.status(404).json({ error: 'Patient not found.' }); return; }
    if (result.alreadyDeactivated) { response.status(409).json({ error: 'Patient is already deactivated.' }); return; }
    response.status(200).json({ status: AccountStatus.DEACTIVATED });
  } catch (error) { next(error); }
});

