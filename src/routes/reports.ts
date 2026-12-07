import { AccountStatus, ClinicalRecordStatus, NotificationType, Prisma, UserRole } from '@prisma/client';
import { Router, type Request } from 'express';
import { requireAuth, requireCsrf, requirePhysiotherapist, requireSameOrigin } from '../auth/middleware.js';
import { prisma } from '../lib/prisma.js';
import { notifyPatientCareTeam } from '../notifications/service.js';

export const reportsRouter = Router();
reportsRouter.use(requireAuth, requirePhysiotherapist);
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const editableStatuses = ['DRAFT', 'FINALIZED'] as const;
const sectionKeys = ['currentCondition', 'progressSincePrevious', 'painProgress', 'functionalImprovements', 'mobilityChanges', 'strengthImprovements', 'treatmentProgress', 'goalsAchieved', 'goalsInProgress', 'challenges', 'clinicalObservations', 'clinicalImpression', 'recommendations', 'continuedTreatmentPlan', 'additionalNotes'] as const;
type ReportSections = Record<(typeof sectionKeys)[number], string>;
type ReportInput = { patientId?: string; title?: string; reportingPeriodStart?: Date | null; reportingPeriodEnd?: Date | null; status?: typeof editableStatuses[number]; sections?: ReportSections };
const allowed = new Set(['patientId', 'title', 'reportingPeriodStart', 'reportingPeriodEnd', 'status', 'sections']);
const patientSelect = { id: true, displayName: true, email: true, phone: true, status: true } satisfies Prisma.UserSelect;
const include = { patient: { select: patientSelect }, author: { select: { id: true, displayName: true, email: true } } } satisfies Prisma.ProgressReportInclude;
const listSelect = { id: true, patientId: true, authorId: true, title: true, reportingPeriodStart: true, reportingPeriodEnd: true, status: true, createdAt: true, updatedAt: true, patientPublicationStatus: true, publishedAt: true, patient: { select: patientSelect }, author: { select: { id: true, displayName: true, email: true } } } satisfies Prisma.ProgressReportSelect;
class InputError extends Error {}
class ConflictError extends Error {}
const auditData = (req: Request) => ({ actorId: req.auth!.user.id, ipAddress: req.ip?.slice(0, 45) ?? null, userAgent: req.get('user-agent')?.slice(0, 512) ?? null });
const isUuid = (value: unknown): value is string => typeof value === 'string' && uuid.test(value);
function parseDate(value: unknown, label: string): Date {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) throw new InputError(`Enter a valid ${label}.`);
  const date = new Date(`${value}T00:00:00.000Z`);
  if (Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== value) throw new InputError(`Enter a valid ${label}.`);
  return date;
}
function parseInput(value: unknown, partial: boolean): ReportInput {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new InputError('Enter valid progress report details.');
  const raw = value as Record<string, unknown>;
  if (Object.keys(raw).some((key) => !allowed.has(key))) throw new InputError('The request contains unsupported report fields.');
  const result: ReportInput = {}, errors: string[] = [];
  if (!partial || Object.hasOwn(raw, 'patientId')) {
    if (!isUuid(raw.patientId)) errors.push('Choose a valid patient.'); else result.patientId = raw.patientId;
  }
  if (!partial || Object.hasOwn(raw, 'title')) {
    if (typeof raw.title !== 'string' || !raw.title.trim() || raw.title.trim().length > 191) errors.push('Title must be between 1 and 191 characters.'); else result.title = raw.title.trim();
  }
  for (const field of ['reportingPeriodStart', 'reportingPeriodEnd'] as const) if (Object.hasOwn(raw, field)) {
    if (raw[field] === null || raw[field] === '') result[field] = null;
    else try { result[field] = parseDate(raw[field], field === 'reportingPeriodStart' ? 'period start date' : 'period end date'); } catch { errors.push(`Enter a valid ${field === 'reportingPeriodStart' ? 'period start' : 'period end'} date.`); }
  }
  if (Object.hasOwn(raw, 'status')) {
    if (raw.status !== 'DRAFT' && raw.status !== 'FINALIZED') errors.push('Report status must be Draft or Finalized.'); else result.status = raw.status;
  }
  if (!partial || Object.hasOwn(raw, 'sections')) {
    if (!raw.sections || typeof raw.sections !== 'object' || Array.isArray(raw.sections)) errors.push('Enter valid report sections.');
    else {
      const rawSections = raw.sections as Record<string, unknown>;
      if (Object.keys(rawSections).some((key) => !sectionKeys.includes(key as (typeof sectionKeys)[number]))) errors.push('The report contains unsupported sections.');
      if (partial && sectionKeys.some((key) => !Object.hasOwn(rawSections, key))) errors.push('Include every report section when updating report content.');
      const sections = {} as ReportSections;
      for (const key of sectionKeys) {
        const item = rawSections[key] ?? '';
        if (typeof item !== 'string' || item.length > 15000) errors.push(`The ${key} section must be text and no longer than 15000 characters.`);
        else sections[key] = item.trim();
      }
      result.sections = sections;
    }
  }
  if (result.reportingPeriodStart && result.reportingPeriodEnd && result.reportingPeriodStart > result.reportingPeriodEnd) errors.push('The reporting period start must be on or before the end date.');
  if (errors.length) throw new InputError(errors.join(' '));
  return result;
}
function summaryFrom(sections: ReportSections) { return JSON.stringify({ format: 'onephysio-progress-report-v1', sections }); }
function auditFields(input: ReportInput) { return Object.keys(input).filter((key) => key !== 'patientId'); }

reportsRouter.get('/patients', async (_req, res, next) => {
  try {
    const patients = await prisma.user.findMany({ where: { role: UserRole.PATIENT }, select: patientSelect, orderBy: [{ status: 'asc' }, { displayName: 'asc' }] });
    res.json({ patients });
  } catch (e) { next(e); }
});

reportsRouter.get('/', async (req, res, next) => {
  try {
    for (const key of ['search', 'patientId', 'status', 'from', 'to', 'page', 'pageSize']) if (req.query[key] !== undefined && typeof req.query[key] !== 'string') throw new InputError(`${key} must be a single value.`);
    const search = typeof req.query.search === 'string' ? req.query.search.trim() : '';
    const patientId = typeof req.query.patientId === 'string' && req.query.patientId ? req.query.patientId : undefined;
    const status = typeof req.query.status === 'string' ? req.query.status : 'ALL';
    const page = req.query.page === undefined ? 1 : Number(req.query.page), pageSize = req.query.pageSize === undefined ? 10 : Number(req.query.pageSize);
    if (search.length > 120 || (patientId && !isUuid(patientId)) || !['ALL', 'DRAFT', 'FINALIZED', 'ARCHIVED'].includes(status) || !Number.isInteger(page) || page < 1 || page > 1_000_000 || !Number.isInteger(pageSize) || pageSize < 1 || pageSize > 100) throw new InputError('Choose valid search, filter, and pagination values.');
    const from = req.query.from ? parseDate(req.query.from, 'start date') : undefined;
    const to = req.query.to ? new Date(parseDate(req.query.to, 'end date').getTime() + 86_399_999) : undefined;
    if (from && to && from > to) throw new InputError('Start date must be before the end date.');
    const where: Prisma.ProgressReportWhereInput = {
      ...(status === 'ALL' ? {} : { status: status as ClinicalRecordStatus }),
      ...(patientId ? { patientId } : {}),
      ...(from || to ? { createdAt: { ...(from ? { gte: from } : {}), ...(to ? { lte: to } : {}) } } : {}),
      ...(search ? { OR: [{ title: { contains: search } }, { summary: { contains: search } }, { patient: { is: { OR: [{ displayName: { contains: search } }, { email: { contains: search } }] } } }] } : {}),
    };
    const [items, total] = await prisma.$transaction([prisma.progressReport.findMany({ where, select: listSelect, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], skip: (page - 1) * pageSize, take: pageSize }), prisma.progressReport.count({ where })]);
    res.json({ items, total, page, pageSize, totalPages: Math.ceil(total / pageSize) });
  } catch (e) { if (e instanceof InputError) res.status(400).json({ error: e.message }); else next(e); }
});

reportsRouter.get('/:id', async (req, res, next) => {
  try {
    if (!isUuid(req.params.id)) { res.status(400).json({ error: 'Invalid report ID.' }); return; }
    const report = await prisma.progressReport.findUnique({ where: { id: req.params.id as string }, include });
    if (!report) { res.status(404).json({ error: 'Progress report not found.' }); return; }
    const history = await prisma.auditLog.findMany({ where: { targetType: 'PROGRESS_REPORT', targetId: report.id }, include: { actor: { select: { id: true, displayName: true, email: true } } }, orderBy: { occurredAt: 'desc' } });
    res.json({ report, history });
  } catch (e) { next(e); }
});

reportsRouter.post('/', requireSameOrigin, requireCsrf, async (req, res, next) => {
  try {
    const input = parseInput(req.body, false);
    const report = await prisma.$transaction(async (tx) => {
      await tx.$queryRaw<Array<{ id: string }>>`SELECT id FROM users WHERE id = ${input.patientId!} FOR UPDATE`;
      const patient = await tx.user.findFirst({ where: { id: input.patientId!, role: UserRole.PATIENT, status: AccountStatus.ACTIVE, deactivatedAt: null }, select: { id: true } });
      if (!patient) throw new InputError('Choose an active patient.');
      const created = await tx.progressReport.create({ data: { patientId: input.patientId!, authorId: req.auth!.user.id, title: input.title!, summary: summaryFrom(input.sections!), reportingPeriodStart: input.reportingPeriodStart ?? null, reportingPeriodEnd: input.reportingPeriodEnd ?? null, status: input.status ?? ClinicalRecordStatus.DRAFT }, include });
      await tx.auditLog.create({ data: { ...auditData(req), subjectPatientId: created.patientId, action: 'PROGRESS_REPORT_CREATED', targetType: 'PROGRESS_REPORT', targetId: created.id, details: { status: created.status, fields: auditFields(input) } } });
      await notifyPatientCareTeam(tx, created.patientId, { sourceType: 'PROGRESS_REPORT_CREATED', sourceId: created.id, type: NotificationType.CLINICAL_UPDATE, title: 'Progress report created', body: 'A progress report was added to this patient record.', resourceType: 'PROGRESS_REPORT', resourceId: created.id });
      return created;
    }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
    res.status(201).json({ report });
  } catch (e) { if (e instanceof InputError) res.status(400).json({ error: e.message }); else if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2034') res.status(409).json({ error: 'The patient record changed concurrently. Refresh and try again.' }); else next(e); }
});

reportsRouter.patch('/:id', requireSameOrigin, requireCsrf, async (req, res, next) => {
  try {
    if (!isUuid(req.params.id)) { res.status(400).json({ error: 'Invalid report ID.' }); return; }
    const input = parseInput(req.body, true);
    if (!Object.keys(input).some((key) => key !== 'patientId')) throw new InputError('Enter at least one field to update.');
    const report = await prisma.$transaction(async (tx) => {
      const reportId = req.params.id as string;
      await tx.$queryRaw<Array<{ id: string }>>`SELECT id FROM progress_reports WHERE id = ${reportId} FOR UPDATE`;
      const current = await tx.progressReport.findUnique({ where: { id: reportId } });
      if (!current) return null;
      if (current.status === ClinicalRecordStatus.ARCHIVED) throw new ConflictError('Archived reports cannot be edited.');
      if (input.patientId && input.patientId !== current.patientId) throw new InputError('A report cannot be moved to another patient.');
      const periodStart = input.reportingPeriodStart === undefined ? current.reportingPeriodStart : input.reportingPeriodStart;
      const periodEnd = input.reportingPeriodEnd === undefined ? current.reportingPeriodEnd : input.reportingPeriodEnd;
      if (periodStart && periodEnd && periodStart > periodEnd) throw new InputError('The reporting period start must be on or before the end date.');
      const data: Prisma.ProgressReportUpdateInput = {};
      if (input.title !== undefined) data.title = input.title;
      if (input.sections !== undefined) data.summary = summaryFrom(input.sections);
      if (input.reportingPeriodStart !== undefined) data.reportingPeriodStart = input.reportingPeriodStart;
      if (input.reportingPeriodEnd !== undefined) data.reportingPeriodEnd = input.reportingPeriodEnd;
      if (input.status !== undefined) data.status = input.status;
      const updated = await tx.progressReport.update({ where: { id: reportId }, data, include });
      await tx.auditLog.create({ data: { ...auditData(req), subjectPatientId: updated.patientId, action: 'PROGRESS_REPORT_UPDATED', targetType: 'PROGRESS_REPORT', targetId: updated.id, details: { changedFields: auditFields(input), previousStatus: current.status, status: updated.status } } });
      return updated;
    }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
    if (!report) { res.status(404).json({ error: 'Progress report not found.' }); return; }
    res.json({ report });
  } catch (e) { if (e instanceof InputError) res.status(400).json({ error: e.message }); else if (e instanceof ConflictError) res.status(409).json({ error: e.message }); else if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2034') res.status(409).json({ error: 'The report changed concurrently. Refresh and try again.' }); else next(e); }
});
