import { AccountStatus, AssignmentStatus, NotificationType, Prisma, UserRole } from '@prisma/client';
import { Router, type Request } from 'express';
import { requireAuth, requireCsrf, requirePhysiotherapist, requireSameOrigin } from '../auth/middleware.js';
import { prisma } from '../lib/prisma.js';
import { notifyPatientCareTeam, notifyPhysiotherapists, notifyUsers } from '../notifications/service.js';

export const assignmentsRouter = Router();
assignmentsRouter.use(requireAuth, requirePhysiotherapist);
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const auditData = (req: Request) => ({ actorId: req.auth!.user.id, ipAddress: req.ip?.slice(0, 45) ?? null, userAgent: req.get('user-agent')?.slice(0, 512) ?? null });
class InputError extends Error {}
class ConflictError extends Error {}
function id(value: unknown) { return typeof value === 'string' && uuid.test(value); }
function unique(error: unknown) { return error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002'; }
const include = {
  patient: { select: { id: true, displayName: true, email: true, phone: true, status: true } },
  consultant: { select: { id: true, displayName: true, email: true, phone: true, status: true, consultantProfile: { select: { professionalTitle: true, specialty: true } } } },
  assignedBy: { select: { id: true, displayName: true, email: true } },
} satisfies Prisma.ConsultantPatientAssignmentInclude;

assignmentsRouter.get('/', async (req, res, next) => {
  try {
    for (const key of ['search', 'status', 'page', 'pageSize']) if (req.query[key] !== undefined && typeof req.query[key] !== 'string') throw new InputError(`${key} must be a single value.`);
    const search = typeof req.query.search === 'string' ? req.query.search.trim() : '';
    const status = typeof req.query.status === 'string' ? req.query.status : 'ACTIVE';
    const page = req.query.page === undefined ? 1 : Number(req.query.page), pageSize = req.query.pageSize === undefined ? 10 : Number(req.query.pageSize);
    if (search.length > 120 || !['ACTIVE', 'REVOKED', 'ALL'].includes(status) || !Number.isInteger(page) || page < 1 || page > 1_000_000 || !Number.isInteger(pageSize) || pageSize < 1 || pageSize > 100) throw new InputError('Choose valid search, status, and pagination values.');
    const where: Prisma.ConsultantPatientAssignmentWhereInput = { ...(status === 'ALL' ? {} : { status: status as AssignmentStatus }), ...(search ? { OR: [
      { patient: { is: { OR: [{ displayName: { contains: search } }, { email: { contains: search } }] } } },
      { consultant: { is: { OR: [{ displayName: { contains: search } }, { email: { contains: search } }] } } },
    ] } : {}) };
    const [items, total] = await prisma.$transaction([prisma.consultantPatientAssignment.findMany({ where, include, orderBy: [{ assignedAt: 'desc' }, { id: 'desc' }], skip: (page - 1) * pageSize, take: pageSize }), prisma.consultantPatientAssignment.count({ where })]);
    res.json({ items, total, page, pageSize, totalPages: Math.ceil(total / pageSize) });
  } catch (e) { if (e instanceof InputError) res.status(400).json({ error: e.message }); else next(e); }
});

assignmentsRouter.get('/options', async (_req, res, next) => {
  try {
    const [patients, consultants] = await Promise.all([
      prisma.user.findMany({ where: { role: UserRole.PATIENT, status: AccountStatus.ACTIVE, deactivatedAt: null }, select: { id: true, displayName: true, email: true }, orderBy: { displayName: 'asc' } }),
      prisma.user.findMany({ where: { role: UserRole.CONSULTANT, status: AccountStatus.ACTIVE, deactivatedAt: null }, select: { id: true, displayName: true, email: true, consultantProfile: { select: { professionalTitle: true, specialty: true } } }, orderBy: { displayName: 'asc' } }),
    ]);
    res.json({ patients, consultants });
  } catch (e) { next(e); }
});

assignmentsRouter.get('/:id', async (req, res, next) => {
  try {
    if (!id(req.params.id)) { res.status(400).json({ error: 'Invalid assignment ID.' }); return; }
    const assignment = await prisma.consultantPatientAssignment.findUnique({ where: { id: req.params.id as string }, include });
    if (!assignment) { res.status(404).json({ error: 'Assignment not found.' }); return; }
    const history = await prisma.auditLog.findMany({ where: { targetType: 'CONSULTANT_PATIENT_ASSIGNMENT', targetId: assignment.id }, include: { actor: { select: { id: true, displayName: true, email: true } } }, orderBy: { occurredAt: 'desc' } });
    res.json({ assignment, history });
  } catch (e) { next(e); }
});

assignmentsRouter.post('/', requireSameOrigin, requireCsrf, async (req, res, next) => {
  try {
    if (!req.body || typeof req.body !== 'object' || Array.isArray(req.body) || Object.keys(req.body).some((key) => !['patientId', 'consultantId'].includes(key)) || !id(req.body.patientId) || !id(req.body.consultantId) || req.body.patientId === req.body.consultantId) throw new InputError('Choose a valid patient and consultant.');
    const patientId = req.body.patientId as string, consultantId = req.body.consultantId as string;
    const assignment = await prisma.$transaction(async (tx) => {
      // Lock both account rows in stable ID order so concurrent requests serialize before checking/upserting the relationship.
      const lockIds = [patientId, consultantId].sort();
      await tx.$queryRaw<Array<{ id: string }>>`SELECT id FROM users WHERE id = ${lockIds[0]} FOR UPDATE`;
      await tx.$queryRaw<Array<{ id: string }>>`SELECT id FROM users WHERE id = ${lockIds[1]} FOR UPDATE`;
      const [patient, consultant] = await Promise.all([
        tx.user.findFirst({ where: { id: patientId, role: UserRole.PATIENT, status: AccountStatus.ACTIVE, deactivatedAt: null }, select: { id: true } }),
        tx.user.findFirst({ where: { id: consultantId, role: UserRole.CONSULTANT, status: AccountStatus.ACTIVE, deactivatedAt: null }, select: { id: true } }),
      ]);
      if (!patient || !consultant) throw new InputError('Only active patients and consultants can be assigned.');
      const existing = await tx.consultantPatientAssignment.findUnique({ where: { consultantId_patientId: { consultantId, patientId } } });
      if (existing?.status === AssignmentStatus.ACTIVE) throw new ConflictError('This consultant is already assigned to the patient.');
      const now = new Date();
      const result = existing
        ? await tx.consultantPatientAssignment.update({ where: { id: existing.id }, data: { status: AssignmentStatus.ACTIVE, assignedAt: now, revokedAt: null, assignedById: req.auth!.user.id }, include })
        : await tx.consultantPatientAssignment.create({ data: { patientId, consultantId, assignedById: req.auth!.user.id }, include });
      await tx.auditLog.create({ data: { ...auditData(req), subjectPatientId: patientId, action: existing ? 'ASSIGNMENT_REACTIVATED' : 'ASSIGNMENT_CREATED', targetType: 'CONSULTANT_PATIENT_ASSIGNMENT', targetId: result.id, details: { patientId, consultantId } } });
      await notifyPatientCareTeam(tx, patientId, { sourceType: 'ASSIGNMENT_CHANGED', sourceId: `${result.id}:${result.assignedAt.toISOString()}`, type: NotificationType.ASSIGNMENT_CHANGED, title: 'Patient assigned to consultant', body: 'A patient care assignment was created or reactivated.', resourceType: 'PATIENT', resourceId: patientId });
      return result;
    }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
    res.status(201).json({ assignment });
  } catch (e) { if (e instanceof InputError) res.status(400).json({ error: e.message }); else if (e instanceof ConflictError || unique(e) || (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2034')) res.status(409).json({ error: e instanceof ConflictError ? e.message : 'The assignment changed concurrently. Refresh and try again.' }); else next(e); }
});

assignmentsRouter.post('/:id/revoke', requireSameOrigin, requireCsrf, async (req, res, next) => change(req, res, next, false));
assignmentsRouter.post('/:id/reactivate', requireSameOrigin, requireCsrf, async (req, res, next) => change(req, res, next, true));
async function change(req: Request, res: import('express').Response, next: import('express').NextFunction, activate: boolean) {
  try {
    if (!id(req.params.id)) { res.status(400).json({ error: 'Invalid assignment ID.' }); return; }
    const assignmentId = req.params.id as string;
    if (!req.body || typeof req.body !== 'object' || Array.isArray(req.body) || Object.keys(req.body).length) throw new InputError('The request body must be empty.');
    const result = await prisma.$transaction(async (tx) => {
      const row = await tx.consultantPatientAssignment.findUnique({ where: { id: assignmentId }, select: { id: true, patientId: true, consultantId: true, status: true } });
      if (!row) return null;
      const lockIds = [row.patientId, row.consultantId].sort();
      await tx.$queryRaw<Array<{ id: string }>>`SELECT id FROM users WHERE id = ${lockIds[0]} FOR UPDATE`;
      await tx.$queryRaw<Array<{ id: string }>>`SELECT id FROM users WHERE id = ${lockIds[1]} FOR UPDATE`;
      const current = await tx.consultantPatientAssignment.findUnique({ where: { id: row.id } });
      if (!current || (activate ? current.status !== AssignmentStatus.REVOKED : current.status !== AssignmentStatus.ACTIVE)) return { conflict: true as const };
      if (activate) {
        const [patient, consultant] = await Promise.all([
          tx.user.findFirst({ where: { id: row.patientId, role: UserRole.PATIENT, status: AccountStatus.ACTIVE, deactivatedAt: null }, select: { id: true } }),
          tx.user.findFirst({ where: { id: row.consultantId, role: UserRole.CONSULTANT, status: AccountStatus.ACTIVE, deactivatedAt: null }, select: { id: true } }),
        ]);
        if (!patient || !consultant) throw new InputError('Only active patients and consultants can be assigned.');
      }
      const now = new Date();
      const assignment = await tx.consultantPatientAssignment.update({ where: { id: row.id }, data: activate ? { status: AssignmentStatus.ACTIVE, assignedAt: now, revokedAt: null, assignedById: req.auth!.user.id } : { status: AssignmentStatus.REVOKED, revokedAt: now }, include });
      await tx.auditLog.create({ data: { ...auditData(req), subjectPatientId: row.patientId, action: activate ? 'ASSIGNMENT_REACTIVATED' : 'ASSIGNMENT_REVOKED', targetType: 'CONSULTANT_PATIENT_ASSIGNMENT', targetId: row.id, details: { patientId: row.patientId, consultantId: row.consultantId } } });
      const event = { sourceType: 'ASSIGNMENT_CHANGED', sourceId: `${row.id}:${now.toISOString()}`, type: NotificationType.ASSIGNMENT_CHANGED, title: activate ? 'Patient assigned to consultant' : 'Patient unassigned from consultant', body: activate ? 'A patient care assignment was reactivated.' : 'A patient care assignment was revoked.', patientId: row.patientId, resourceType: 'PATIENT', resourceId: row.patientId } as const;
      await notifyUsers(tx, [row.consultantId], event);
      await notifyPhysiotherapists(tx, event);
      return { assignment };
    }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
    if (!result) { res.status(404).json({ error: 'Assignment not found.' }); return; }
    if ('conflict' in result) { res.status(409).json({ error: activate ? 'Assignment is already active.' : 'Assignment is already revoked.' }); return; }
    res.json(result);
  } catch (e) { if (e instanceof InputError) res.status(400).json({ error: e.message }); else if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2034') res.status(409).json({ error: 'The assignment changed concurrently. Refresh and try again.' }); else next(e); }
}
