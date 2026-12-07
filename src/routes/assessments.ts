import { AccountStatus, ClinicalRecordStatus, NotificationType, Prisma, UserRole } from '@prisma/client';
import { Router, type Request } from 'express';
import { requireAuth, requireCsrf, requirePhysiotherapist, requireSameOrigin } from '../auth/middleware.js';
import { prisma } from '../lib/prisma.js';
import { notifyPatientCareTeam } from '../notifications/service.js';

export const assessmentsRouter = Router();
assessmentsRouter.use(requireAuth, requirePhysiotherapist);
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const editableStatuses = [ClinicalRecordStatus.DRAFT, ClinicalRecordStatus.FINALIZED] as const;
class InputError extends Error {}
class ConflictError extends Error {}
const auditData = (req: Request) => ({ actorId: req.auth!.user.id, ipAddress: req.ip?.slice(0, 45) ?? null, userAgent: req.get('user-agent')?.slice(0, 512) ?? null });
const patientSelect = { id: true, displayName: true, email: true, phone: true, status: true } satisfies Prisma.UserSelect;
const include = { patient: { select: patientSelect }, author: { select: { id: true, displayName: true, email: true } } } satisfies Prisma.ClinicalAssessmentInclude;
const listSelect = { id: true, patientId: true, authorId: true, title: true, assessmentDate: true, status: true, painScore: true, patientPublicationStatus: true, publishedAt: true, createdAt: true, updatedAt: true, patient: { select: patientSelect }, author: { select: { id: true, displayName: true, email: true } } } satisfies Prisma.ClinicalAssessmentSelect;
function isUuid(value: unknown): value is string { return typeof value === 'string' && uuid.test(value); }
function parseDate(value: unknown, label: string): Date {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:?\d{2})?)?$/.test(value)) throw new InputError(`Enter a valid ${label}.`);
  const date = new Date(value.length === 10 ? `${value}T12:00:00.000Z` : value);
  if (Number.isNaN(date.getTime()) || (value.length === 10 && date.toISOString().slice(0, 10) !== value)) throw new InputError(`Enter a valid ${label}.`);
  return date;
}
function parseFilterDate(value: unknown, label: string, endOfDay = false): Date {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) throw new InputError(`Enter a valid ${label}.`);
  const date = new Date(`${value}T${endOfDay ? '23:59:59.999' : '00:00:00.000'}Z`);
  if (Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== value) throw new InputError(`Enter a valid ${label}.`);
  return date;
}
type AssessmentInput = { patientId?: string; title?: string; assessmentDate?: Date; status?: typeof editableStatuses[number]; subjective?: string | null; objective?: string | null; clinicalImpression?: string | null; goals?: string | null; treatmentPlan?: string | null; painScore?: number | null };
const allowedFields = new Set(['patientId', 'title', 'assessmentDate', 'status', 'subjective', 'objective', 'clinicalImpression', 'goals', 'treatmentPlan', 'painScore']);
function parseInput(value: unknown, partial: boolean): AssessmentInput {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new InputError('Enter valid assessment details.');
  const raw = value as Record<string, unknown>;
  if (Object.keys(raw).some((field) => !allowedFields.has(field))) throw new InputError('The request contains unsupported assessment fields.');
  const result: AssessmentInput = {}, errors: string[] = [];
  if (!partial || Object.hasOwn(raw, 'patientId')) {
    if (!isUuid(raw.patientId)) errors.push('Choose a valid patient.'); else result.patientId = raw.patientId;
  }
  if (!partial || Object.hasOwn(raw, 'title')) {
    if (typeof raw.title !== 'string' || !raw.title.trim() || raw.title.trim().length > 191) errors.push('Title must be between 1 and 191 characters.'); else result.title = raw.title.trim();
  }
  if (!partial || Object.hasOwn(raw, 'assessmentDate')) {
    try { result.assessmentDate = parseDate(raw.assessmentDate, 'assessment date'); } catch { errors.push('Enter a valid assessment date.'); }
  }
  if (Object.hasOwn(raw, 'status')) {
    if (raw.status !== 'DRAFT' && raw.status !== 'FINALIZED') errors.push('Assessment status must be Draft or Finalized.'); else result.status = raw.status;
  }
  const textFields = ['subjective', 'objective', 'clinicalImpression', 'goals', 'treatmentPlan'] as const;
  const limits: Record<(typeof textFields)[number], number> = { subjective: 30000, objective: 30000, clinicalImpression: 20000, goals: 20000, treatmentPlan: 30000 };
  for (const field of textFields) if (Object.hasOwn(raw, field)) {
    if (raw[field] !== null && typeof raw[field] !== 'string') errors.push(`${field} must be text or empty.`);
    else if (typeof raw[field] === 'string' && raw[field].length > limits[field]) errors.push(`${field} exceeds the maximum length.`);
    else result[field] = typeof raw[field] === 'string' ? raw[field].trim() || null : null;
  }
  if (Object.hasOwn(raw, 'painScore')) {
    if (raw.painScore !== null && (!Number.isInteger(raw.painScore) || (raw.painScore as number) < 0 || (raw.painScore as number) > 10)) errors.push('Pain score must be between 0 and 10.');
    else result.painScore = raw.painScore as number | null;
  }
  if (errors.length) throw new InputError(errors.join(' '));
  return result;
}
function auditDetails(input: AssessmentInput) { return { changedFields: Object.keys(input).filter((field) => field !== 'patientId') }; }

assessmentsRouter.get('/patients', async (_req, res, next) => {
  try {
    const patients = await prisma.user.findMany({ where: { role: UserRole.PATIENT }, select: patientSelect, orderBy: [{ status: 'asc' }, { displayName: 'asc' }] });
    res.json({ patients });
  } catch (e) { next(e); }
});

assessmentsRouter.get('/', async (req, res, next) => {
  try {
    for (const key of ['search', 'patientId', 'status', 'from', 'to', 'page', 'pageSize']) if (req.query[key] !== undefined && typeof req.query[key] !== 'string') throw new InputError(`${key} must be a single value.`);
    const search = typeof req.query.search === 'string' ? req.query.search.trim() : '';
    const patientId = typeof req.query.patientId === 'string' && req.query.patientId ? req.query.patientId : undefined;
    const status = typeof req.query.status === 'string' ? req.query.status : 'ALL';
    const page = req.query.page === undefined ? 1 : Number(req.query.page), pageSize = req.query.pageSize === undefined ? 10 : Number(req.query.pageSize);
    if (search.length > 120 || (patientId && !isUuid(patientId)) || !['ALL', 'DRAFT', 'FINALIZED', 'ARCHIVED'].includes(status) || !Number.isInteger(page) || page < 1 || page > 1_000_000 || !Number.isInteger(pageSize) || pageSize < 1 || pageSize > 100) throw new InputError('Choose valid search, filter, and pagination values.');
    const from = req.query.from ? parseFilterDate(req.query.from, 'start date') : undefined;
    const to = req.query.to ? parseFilterDate(req.query.to, 'end date', true) : undefined;
    if (from && to && from > to) throw new InputError('Start date must be before end date.');
    const where: Prisma.ClinicalAssessmentWhereInput = {
      ...(status === 'ALL' ? {} : { status: status as ClinicalRecordStatus }),
      ...(patientId ? { patientId } : {}),
      ...(from || to ? { assessmentDate: { ...(from ? { gte: from } : {}), ...(to ? { lte: to } : {}) } } : {}),
      ...(search ? { OR: [
        { title: { contains: search } },
        { patient: { is: { OR: [{ displayName: { contains: search } }, { email: { contains: search } }] } } },
      ] } : {}),
    };
    const [items, total] = await prisma.$transaction([prisma.clinicalAssessment.findMany({ where, select: listSelect, orderBy: [{ assessmentDate: 'desc' }, { id: 'desc' }], skip: (page - 1) * pageSize, take: pageSize }), prisma.clinicalAssessment.count({ where })]);
    res.json({ items, total, page, pageSize, totalPages: Math.ceil(total / pageSize) });
  } catch (e) { if (e instanceof InputError) res.status(400).json({ error: e.message }); else next(e); }
});

assessmentsRouter.get('/:id', async (req, res, next) => {
  try {
    if (!isUuid(req.params.id)) { res.status(400).json({ error: 'Invalid assessment ID.' }); return; }
    const assessment = await prisma.clinicalAssessment.findUnique({ where: { id: req.params.id as string }, include });
    if (!assessment) { res.status(404).json({ error: 'Assessment not found.' }); return; }
    const history = await prisma.auditLog.findMany({ where: { targetType: 'CLINICAL_ASSESSMENT', targetId: assessment.id }, include: { actor: { select: { id: true, displayName: true, email: true } } }, orderBy: { occurredAt: 'desc' } });
    res.json({ assessment, history });
  } catch (e) { next(e); }
});

assessmentsRouter.post('/', requireSameOrigin, requireCsrf, async (req, res, next) => {
  try {
    const input = parseInput(req.body, false);
    const assessment = await prisma.$transaction(async (tx) => {
      await tx.$queryRaw<Array<{ id: string }>>`SELECT id FROM users WHERE id = ${input.patientId!} FOR UPDATE`;
      const patient = await tx.user.findFirst({ where: { id: input.patientId!, role: UserRole.PATIENT, status: AccountStatus.ACTIVE, deactivatedAt: null }, select: { id: true } });
      if (!patient) throw new InputError('Choose an active patient.');
      const created = await tx.clinicalAssessment.create({ data: { patientId: input.patientId!, authorId: req.auth!.user.id, title: input.title!, assessmentDate: input.assessmentDate!, status: input.status ?? ClinicalRecordStatus.DRAFT, subjective: input.subjective ?? null, objective: input.objective ?? null, clinicalImpression: input.clinicalImpression ?? null, goals: input.goals ?? null, treatmentPlan: input.treatmentPlan ?? null, painScore: input.painScore ?? null }, include });
      await tx.auditLog.create({ data: { ...auditData(req), subjectPatientId: created.patientId, action: 'CLINICAL_ASSESSMENT_CREATED', targetType: 'CLINICAL_ASSESSMENT', targetId: created.id, details: { status: created.status, fields: auditDetails(input).changedFields } } });
      await notifyPatientCareTeam(tx, created.patientId, { sourceType: 'CLINICAL_ASSESSMENT_CREATED', sourceId: created.id, type: NotificationType.CLINICAL_UPDATE, title: 'Clinical assessment created', body: 'A clinical assessment was added to this patient record.', resourceType: 'ASSESSMENT', resourceId: created.id });
      return created;
    }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
    res.status(201).json({ assessment });
  } catch (e) { if (e instanceof InputError) res.status(400).json({ error: e.message }); else if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2034') res.status(409).json({ error: 'The patient record changed concurrently. Refresh and try again.' }); else next(e); }
});

assessmentsRouter.patch('/:id', requireSameOrigin, requireCsrf, async (req, res, next) => {
  try {
    if (!isUuid(req.params.id)) { res.status(400).json({ error: 'Invalid assessment ID.' }); return; }
    const input = parseInput(req.body, true);
    if (!Object.keys(input).some((field) => field !== 'patientId')) throw new InputError('Enter at least one field to update.');
    const assessment = await prisma.$transaction(async (tx) => {
      const assessmentId = req.params.id as string;
      await tx.$queryRaw<Array<{ id: string }>>`SELECT id FROM clinical_assessments WHERE id = ${assessmentId} FOR UPDATE`;
      const current = await tx.clinicalAssessment.findUnique({ where: { id: assessmentId } });
      if (!current) return null;
      if (current.status === ClinicalRecordStatus.ARCHIVED) throw new ConflictError('Archived assessments cannot be edited.');
      if (input.patientId && input.patientId !== current.patientId) throw new InputError('An assessment cannot be moved to another patient.');
      const data: Prisma.ClinicalAssessmentUpdateInput = {};
      for (const field of ['title', 'assessmentDate', 'status', 'subjective', 'objective', 'clinicalImpression', 'goals', 'treatmentPlan', 'painScore'] as const) if (input[field] !== undefined) (data as Record<string, unknown>)[field] = input[field];
      const updated = await tx.clinicalAssessment.update({ where: { id: assessmentId }, data, include });
      await tx.auditLog.create({ data: { ...auditData(req), subjectPatientId: updated.patientId, action: 'CLINICAL_ASSESSMENT_UPDATED', targetType: 'CLINICAL_ASSESSMENT', targetId: updated.id, details: { changedFields: auditDetails(input).changedFields, previousStatus: current.status, status: updated.status } } });
      return updated;
    }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
    if (!assessment) { res.status(404).json({ error: 'Assessment not found.' }); return; }
    res.json({ assessment });
  } catch (e) { if (e instanceof InputError) res.status(400).json({ error: e.message }); else if (e instanceof ConflictError) res.status(409).json({ error: e.message }); else if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2034') res.status(409).json({ error: 'The assessment changed concurrently. Refresh and try again.' }); else next(e); }
});
