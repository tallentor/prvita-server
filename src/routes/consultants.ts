import { AccountStatus, NotificationType, Prisma, UserRole } from '@prisma/client';
import { Router, type Request } from 'express';
import { isValidEmail, normalizeEmail } from '../auth/service.js';
import { issuePatientInvitation } from '../auth/invitations.js';
import { requireAuth, requireCsrf, requirePhysiotherapist, requireSameOrigin } from '../auth/middleware.js';
import { sendPatientInvitationEmail } from '../email/mailer.js';
import { prisma } from '../lib/prisma.js';
import { notifyPhysiotherapists } from '../notifications/service.js';

export const consultantsRouter = Router();
consultantsRouter.use(requireAuth, requirePhysiotherapist);
const statuses = [AccountStatus.INVITED, AccountStatus.ACTIVE, AccountStatus.DEACTIVATED] as const;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const fieldsAllowed = new Set(['displayName', 'email', 'phone', 'professionalTitle', 'specialty', 'registrationNumber', 'organization', 'workPhone']);
const lengths: Record<string, number> = { displayName: 160, phone: 32, professionalTitle: 120, specialty: 160, registrationNumber: 100, organization: 191, workPhone: 32 };
type Input = { displayName?: string; email?: string; phone?: string | null; professionalTitle?: string | null; specialty?: string | null; registrationNumber?: string | null; organization?: string | null; workPhone?: string | null };
class InputError extends Error { constructor(message: string, public fields: Record<string, string> = {}) { super(message); } }
class ConflictError extends Error {}

function parseInput(value: unknown, partial: boolean): Input {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new InputError('Enter valid consultant details.');
  const raw = value as Record<string, unknown>;
  if (Object.keys(raw).some((key) => !fieldsAllowed.has(key))) throw new InputError('The request contains unsupported fields.');
  const result: Input = {}; const errors: Record<string, string> = {};
  if (!partial || Object.hasOwn(raw, 'displayName')) {
    if (typeof raw.displayName !== 'string' || !raw.displayName.trim() || raw.displayName.trim().length > lengths.displayName) errors.displayName = 'Name must be between 1 and 160 characters.';
    else result.displayName = raw.displayName.trim();
  }
  if (!partial || Object.hasOwn(raw, 'email')) {
    if (typeof raw.email !== 'string' || !isValidEmail(normalizeEmail(raw.email))) errors.email = 'Enter a valid email address.';
    else result.email = normalizeEmail(raw.email);
  }
  for (const key of Object.keys(lengths).filter((field) => field !== 'displayName')) {
    if (!Object.hasOwn(raw, key)) continue;
    if (key === 'phone' && typeof raw[key] === 'string') {
      const item = (raw[key] as string).trim();
      if (item.length > lengths[key]) errors[key] = `Use no more than ${lengths[key]} characters.`;
      else result.phone = item || null;
    } else if (raw[key] !== null && typeof raw[key] !== 'string') errors[key] = 'Enter text or leave this field blank.';
    else {
      const item = typeof raw[key] === 'string' ? (raw[key] as string).trim() : '';
      if (item.length > lengths[key]) errors[key] = `Use no more than ${lengths[key]} characters.`;
      else (result as Record<string, unknown>)[key] = item || null;
    }
  }
  if (Object.keys(errors).length) throw new InputError('Check the highlighted consultant details.', errors);
  return result;
}
function auditData(request: Request) { return { actorId: request.auth!.user.id, ipAddress: request.ip?.slice(0, 45) ?? null, userAgent: request.get('user-agent')?.slice(0, 512) ?? null }; }
function unique(error: unknown) { return error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002'; }
function consultantId(request: Request): string | null { const value = request.params.id; return typeof value === 'string' && uuid.test(value) ? value : null; }
const select = { id: true, displayName: true, email: true, phone: true, status: true, createdAt: true, consultantProfile: { select: { professionalTitle: true, specialty: true, registrationNumber: true, organization: true, workPhone: true } }, _count: { select: { assignmentsAsConsultant: { where: { status: 'ACTIVE' } } } } } satisfies Prisma.UserSelect;

consultantsRouter.get('/', async (req, res, next) => {
  try {
    for (const key of ['search', 'status', 'page', 'pageSize']) if (req.query[key] !== undefined && typeof req.query[key] !== 'string') throw new InputError(`${key} must be a single value.`);
    const search = typeof req.query.search === 'string' ? req.query.search.trim() : '';
    const page = req.query.page === undefined ? 1 : Number(req.query.page), pageSize = req.query.pageSize === undefined ? 10 : Number(req.query.pageSize);
    const status = typeof req.query.status === 'string' ? req.query.status : 'ALL';
    if (search.length > 120 || !Number.isInteger(page) || page < 1 || page > 1_000_000 || !Number.isInteger(pageSize) || pageSize < 1 || pageSize > 100 || (status !== 'ALL' && !statuses.includes(status as typeof statuses[number]))) throw new InputError('Choose valid search, status, and pagination values.');
    const where: Prisma.UserWhereInput = { role: UserRole.CONSULTANT, ...(status !== 'ALL' ? { status: status as AccountStatus } : {}), ...(search ? { OR: [{ displayName: { contains: search } }, { email: { contains: search } }, { phone: { contains: search } }] } : {}) };
    const [items, total] = await prisma.$transaction([prisma.user.findMany({ where, select, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], skip: (page - 1) * pageSize, take: pageSize }), prisma.user.count({ where })]);
    res.json({ items, total, page, pageSize, totalPages: Math.ceil(total / pageSize) });
  } catch (e) { if (e instanceof InputError) res.status(400).json({ error: e.message }); else next(e); }
});

consultantsRouter.post('/', requireSameOrigin, requireCsrf, async (req, res, next) => {
  try {
    const input = parseInput(req.body, false); const { displayName, email, phone, ...profile } = input;
    const created = await prisma.$transaction(async (tx) => {
      const user = await tx.user.create({ data: { displayName: displayName!, email: email!, phone: phone ?? null, role: UserRole.CONSULTANT, status: AccountStatus.INVITED, passwordHash: null, consultantProfile: { create: profile } }, select: { id: true, displayName: true, email: true } });
      await notifyPhysiotherapists(tx, { sourceType: 'CONSULTANT_CREATED', sourceId: user.id, type: NotificationType.ACCOUNT_UPDATE, title: 'New consultant created', body: 'A consultant account was added to Prvita.', resourceType: 'CONSULTANT', resourceId: user.id });
      const invitation = await issuePatientInvitation(tx, user.id);
      await tx.auditLog.create({ data: { ...auditData(req), action: 'CONSULTANT_CREATED', targetType: 'USER', targetId: user.id, details: { role: UserRole.CONSULTANT, status: AccountStatus.INVITED } } });
      return { user, invitation };
    });
    let invitationSent = true;
    try { await sendPatientInvitationEmail({ ...created.user, token: created.invitation.token, expiresAt: created.invitation.expiresAt, role: 'CONSULTANT' }); }
    catch { invitationSent = false; await prisma.patientInvitation.updateMany({ where: { id: created.invitation.id, usedAt: null, revokedAt: null }, data: { revokedAt: new Date() } }).catch(() => undefined); }
    res.status(201).json({ consultant: created.user, invitationSent });
  } catch (e) { if (e instanceof InputError) res.status(400).json({ error: e.message, fields: e.fields }); else if (unique(e)) res.status(409).json({ error: 'An account already uses that email or registration number.' }); else next(e); }
});

consultantsRouter.post('/:id/invitation', requireSameOrigin, requireCsrf, async (req, res, next) => {
  try {
    const id = consultantId(req); if (!id) { res.status(400).json({ error: 'Invalid consultant ID.' }); return; }
    const issued = await prisma.$transaction(async (tx) => {
      await tx.$queryRaw<Array<{ id: string }>>`SELECT id FROM users WHERE id = ${id} AND role = 'CONSULTANT' FOR UPDATE`;
      const consultant = await tx.user.findFirst({ where: { id, role: UserRole.CONSULTANT, status: AccountStatus.INVITED, deactivatedAt: null }, select: { id: true, email: true, displayName: true } });
      if (!consultant) return null;
      const invitation = await issuePatientInvitation(tx, id);
      await tx.auditLog.create({ data: { ...auditData(req), action: 'CONSULTANT_INVITATION_RESENT', targetType: 'USER', targetId: id, details: { expiresAt: invitation.expiresAt.toISOString() } } });
      return { consultant, invitation };
    });
    if (!issued) { res.status(404).json({ error: 'An invited consultant account was not found.' }); return; }
    let invitationSent = true;
    try { await sendPatientInvitationEmail({ ...issued.consultant, token: issued.invitation.token, expiresAt: issued.invitation.expiresAt, role: 'CONSULTANT' }); }
    catch { invitationSent = false; await prisma.patientInvitation.updateMany({ where: { id: issued.invitation.id, usedAt: null, revokedAt: null }, data: { revokedAt: new Date() } }).catch(() => undefined); }
    res.status(invitationSent ? 200 : 503).json({ invitationSent, ...(invitationSent ? {} : { error: 'The invitation email could not be sent. Please try again.' }) });
  } catch (e) { next(e); }
});

consultantsRouter.get('/:id', async (req, res, next) => {
  try {
    const id = consultantId(req); if (!id) { res.status(400).json({ error: 'Invalid consultant ID.' }); return; }
    const consultant = await prisma.user.findFirst({ where: { id, role: UserRole.CONSULTANT }, select: { ...select, updatedAt: true, deactivatedAt: true, assignmentsAsConsultant: { orderBy: { assignedAt: 'desc' }, select: { id: true, status: true, assignedAt: true, revokedAt: true, patient: { select: { id: true, displayName: true, email: true, status: true } } } } } });
    if (!consultant) { res.status(404).json({ error: 'Consultant not found.' }); return; }
    const [activeAssignments, totalAssignments] = await Promise.all([prisma.consultantPatientAssignment.count({ where: { consultantId: id, status: 'ACTIVE' } }), prisma.consultantPatientAssignment.count({ where: { consultantId: id } })]);
    res.json({ consultant, assignmentCounts: { active: activeAssignments, total: totalAssignments } });
  } catch (e) { next(e); }
});

consultantsRouter.patch('/:id', requireSameOrigin, requireCsrf, async (req, res, next) => {
  try {
    const id = consultantId(req); if (!id) { res.status(400).json({ error: 'Invalid consultant ID.' }); return; }
    const input = parseInput(req.body, true); if (!Object.keys(input).length) throw new InputError('Enter at least one field to update.');
    const consultant = await prisma.$transaction(async (tx) => {
      await tx.$queryRaw<Array<{ id: string }>>`SELECT id FROM users WHERE id = ${id} AND role = 'CONSULTANT' FOR UPDATE`;
      const current = await tx.user.findFirst({ where: { id, role: UserRole.CONSULTANT }, include: { consultantProfile: true } });
      if (!current) return null; if (current.status === AccountStatus.DEACTIVATED) throw new ConflictError('Reactivate this consultant before editing.');
      const userData: Prisma.UserUpdateInput = {}; const profile: Prisma.ConsultantProfileUpdateWithoutUserInput = {}; const changed: string[] = [];
      for (const key of ['displayName', 'email', 'phone'] as const) if (input[key] !== undefined && input[key] !== current[key]) { (userData as Record<string, unknown>)[key] = input[key]; changed.push(key); }
      for (const key of ['professionalTitle', 'specialty', 'registrationNumber', 'organization', 'workPhone'] as const) if (input[key] !== undefined && input[key] !== current.consultantProfile?.[key]) { (profile as Record<string, unknown>)[key] = input[key]; changed.push(key); }
      if (Object.keys(userData).length) await tx.user.update({ where: { id }, data: userData });
      if (input.email !== undefined && input.email !== current.email && current.status === AccountStatus.INVITED) await tx.patientInvitation.updateMany({ where: { userId: id, usedAt: null, revokedAt: null }, data: { revokedAt: new Date() } });
      if (Object.keys(profile).length) await tx.consultantProfile.update({ where: { userId: id }, data: profile });
      if (changed.length) await tx.auditLog.create({ data: { ...auditData(req), action: 'CONSULTANT_UPDATED', targetType: 'USER', targetId: id, details: { changedFields: changed } } });
      return tx.user.findFirst({ where: { id, role: UserRole.CONSULTANT }, select });
    });
    if (!consultant) res.status(404).json({ error: 'Consultant not found.' }); else res.json({ consultant });
  } catch (e) { if (e instanceof InputError) res.status(400).json({ error: e.message, fields: e.fields }); else if (e instanceof ConflictError) res.status(409).json({ error: e.message }); else if (unique(e)) res.status(409).json({ error: 'An account already uses that email or registration number.' }); else next(e); }
});

consultantsRouter.post('/:id/deactivate', requireSameOrigin, requireCsrf, async (req, res, next) => changeStatus(req, res, next, false));
consultantsRouter.post('/:id/reactivate', requireSameOrigin, requireCsrf, async (req, res, next) => changeStatus(req, res, next, true));
async function changeStatus(req: Request, res: import('express').Response, next: import('express').NextFunction, activate: boolean) {
  try {
    const id = consultantId(req); if (!id) { res.status(400).json({ error: 'Invalid consultant ID.' }); return; }
    const result = await prisma.$transaction(async (tx) => {
      await tx.$queryRaw<Array<{ id: string }>>`SELECT id FROM users WHERE id = ${id} AND role = 'CONSULTANT' FOR UPDATE`;
      const current = await tx.user.findFirst({ where: { id, role: UserRole.CONSULTANT }, select: { id: true, displayName: true, email: true, status: true, passwordHash: true } });
      if (!current) return null;
      if ((activate && current.status !== AccountStatus.DEACTIVATED) || (!activate && current.status === AccountStatus.DEACTIVATED)) return { conflict: true as const };
      const now = new Date(); const newStatus = activate ? current.passwordHash ? AccountStatus.ACTIVE : AccountStatus.INVITED : AccountStatus.DEACTIVATED;
      await tx.user.update({ where: { id }, data: { status: newStatus, deactivatedAt: activate ? null : now } });
      let invitation: Awaited<ReturnType<typeof issuePatientInvitation>> | null = null;
      let revokedSessions = 0, revokedInvitations = 0;
      if (activate && newStatus === AccountStatus.INVITED) invitation = await issuePatientInvitation(tx, id);
      if (!activate) {
        revokedSessions = (await tx.authSession.updateMany({ where: { userId: id, revokedAt: null }, data: { revokedAt: now } })).count;
        revokedInvitations = (await tx.patientInvitation.updateMany({ where: { userId: id, usedAt: null, revokedAt: null }, data: { revokedAt: now } })).count;
      }
      await tx.auditLog.create({ data: { ...auditData(req), action: activate ? 'CONSULTANT_REACTIVATED' : 'CONSULTANT_DEACTIVATED', targetType: 'USER', targetId: id, details: { previousStatus: current.status, status: newStatus, revokedSessions, revokedInvitations } } });
      return { current, status: newStatus, invitation };
    });
    if (!result) { res.status(404).json({ error: 'Consultant not found.' }); return; }
    if ('conflict' in result) { res.status(409).json({ error: activate ? 'Consultant is not deactivated.' : 'Consultant is already deactivated.' }); return; }
    let invitationSent: boolean | undefined;
    if (result.invitation) {
      invitationSent = true;
      try { await sendPatientInvitationEmail({ email: result.current.email, displayName: result.current.displayName, token: result.invitation.token, expiresAt: result.invitation.expiresAt, role: 'CONSULTANT' }); }
      catch { invitationSent = false; await prisma.patientInvitation.updateMany({ where: { id: result.invitation.id, usedAt: null, revokedAt: null }, data: { revokedAt: new Date() } }).catch(() => undefined); }
    }
    res.json({ status: result.status, ...(invitationSent === undefined ? {} : { invitationSent }) });
  } catch (e) { next(e); }
}
