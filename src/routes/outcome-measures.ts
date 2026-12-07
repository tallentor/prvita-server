import { AccountStatus, AssignmentStatus, NotificationType, Prisma, UserRole } from '@prisma/client';
import { Router, type Request, type Response, type NextFunction } from 'express';
import { requireAuth, requireCsrf, requirePhysiotherapist, requireSameOrigin } from '../auth/middleware.js';
import { prisma } from '../lib/prisma.js';
import { instrumentKeys, scoreAnswers, type InstrumentKey, type ScoreResult } from '../outcome-measures/scoring.js';
import { notifyPatientCareTeam } from '../notifications/service.js';

export const outcomeMeasuresRouter = Router();
outcomeMeasuresRouter.use(requireAuth);

type MeasureInput = { patientId?: string; instrument?: InstrumentKey; assessmentDate?: Date; answers?: Array<number | null>; notes?: string | null };
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const allowedFields = new Set(['patientId', 'instrument', 'assessmentDate', 'answers', 'notes']);
const patientSelect = { id: true, displayName: true, email: true, status: true } satisfies Prisma.UserSelect;
const measureInclude = { patient: { select: patientSelect }, author: { select: { id: true, displayName: true, email: true } } } satisfies Prisma.OutcomeMeasureInclude;
const listSelect = { id: true, patientId: true, authorId: true, instrument: true, instrumentVersion: true, score: true, maximumScore: true, scoreUnit: true, scoreDetails: true, notes: true, measuredAt: true, createdAt: true, updatedAt: true, patient: { select: patientSelect }, author: { select: { id: true, displayName: true, email: true } } } satisfies Prisma.OutcomeMeasureSelect;
class InputError extends Error {}
const isUuid = (value: unknown): value is string => typeof value === 'string' && uuid.test(value);
const auditData = (req: Request) => ({ actorId: req.auth!.user.id, ipAddress: req.ip?.slice(0, 45) ?? null, userAgent: req.get('user-agent')?.slice(0, 512) ?? null });

function parseDate(value: unknown, label: string, endOfDay = false): Date {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) throw new InputError(`Enter a valid ${label}.`);
  const date = new Date(`${value}T${endOfDay ? '23:59:59.999' : '00:00:00.000'}Z`);
  if (Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== value) throw new InputError(`Enter a valid ${label}.`);
  return date;
}

function parseInput(value: unknown, partial: boolean): MeasureInput {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new InputError('Enter valid outcome assessment details.');
  const raw = value as Record<string, unknown>, errors: string[] = [], result: MeasureInput = {};
  if (Object.keys(raw).some((field) => !allowedFields.has(field))) throw new InputError('The request contains unsupported outcome measure fields.');
  if (partial && Object.hasOwn(raw, 'patientId')) errors.push('An outcome assessment cannot be moved to another patient.');
  if (partial && Object.hasOwn(raw, 'instrument') && !Object.hasOwn(raw, 'answers')) errors.push('Include item responses when changing the outcome measure type.');
  if (!partial) {
    if (!isUuid(raw.patientId)) errors.push('Choose a valid patient.'); else result.patientId = raw.patientId;
  }
  if (!partial || Object.hasOwn(raw, 'instrument')) {
    if (typeof raw.instrument !== 'string' || !instrumentKeys.includes(raw.instrument as InstrumentKey)) errors.push('Choose a supported outcome measure.');
    else result.instrument = raw.instrument as InstrumentKey;
  }
  if (!partial || Object.hasOwn(raw, 'assessmentDate')) {
    try { result.assessmentDate = parseDate(raw.assessmentDate, 'assessment date'); } catch { errors.push('Enter a valid assessment date.'); }
  }
  if (!partial || Object.hasOwn(raw, 'answers')) {
    if (partial && Object.hasOwn(raw, 'answers') && !Object.hasOwn(raw, 'instrument')) errors.push('Include the outcome measure type with item responses.');
    const instrument = (result.instrument ?? raw.instrument) as InstrumentKey | undefined;
    const answers = raw.answers;
    const expected = instrument === 'VAS_NRS' ? 1 : instrument === 'ODI' || instrument === 'NDI' ? 10 : instrument === 'LEFS' ? 20 : instrument === 'DASH' ? 30 : 0;
    if (!Array.isArray(answers) || answers.length !== expected) errors.push('Enter the expected number of item responses for this measure.');
    else {
      const max = instrument === 'LEFS' ? 4 : instrument === 'DASH' ? 5 : instrument === 'VAS_NRS' ? 10 : 5;
      const min = instrument === 'DASH' ? 1 : 0;
      const parsedAnswers: Array<number | null> = [];
      answers.forEach((answer) => {
        if (answer === null) parsedAnswers.push(null);
        else if (!Number.isInteger(answer) || (answer as number) < min || (answer as number) > max) { errors.push(`Responses must be whole numbers from ${min} to ${max}.`); }
        else parsedAnswers.push(answer as number);
      });
      const answered = parsedAnswers.filter((answer) => answer !== null).length;
      if (instrument === 'VAS_NRS' && answered !== 1) errors.push('Enter a pain score from 0 to 10.');
      if (instrument === 'LEFS' && answered !== 20) errors.push('Answer all 20 LEFS item scores.');
      if ((instrument === 'ODI' || instrument === 'NDI') && answered < 1) errors.push('Answer at least one item.');
      if (instrument === 'DASH' && answered < 27) errors.push('At least 27 of 30 DASH item scores are required to calculate a score.');
      result.answers = parsedAnswers;
    }
  }
  if (!partial || Object.hasOwn(raw, 'notes')) {
    if (raw.notes === null || raw.notes === '') result.notes = null;
    else if (typeof raw.notes !== 'string' || raw.notes.length > 5000) errors.push('Notes must be text no longer than 5000 characters.');
    else result.notes = raw.notes.trim() || null;
  }
  if (errors.length) throw new InputError(errors.join(' '));
  return result;
}

function calculate(input: MeasureInput): ScoreResult {
  return scoreAnswers(input.instrument!, input.answers!);
}

function consultantPatientWhere(req: Request): Prisma.UserWhereInput {
  return { status: AccountStatus.ACTIVE, deactivatedAt: null, assignmentsAsPatient: { some: { consultantId: req.auth!.user.id, status: AssignmentStatus.ACTIVE } } };
}

function requireMeasureReader(req: Request, res: Response, next: NextFunction) {
  if (req.auth?.user.role !== UserRole.PHYSIOTHERAPIST && req.auth?.user.role !== UserRole.CONSULTANT) {
    res.status(403).json({ error: 'Outcome measure access is not permitted for this account.' }); return;
  }
  next();
}

outcomeMeasuresRouter.get('/patients', requireMeasureReader, async (req, res, next) => {
  try {
    const isConsultant = req.auth!.user.role === UserRole.CONSULTANT;
    const patients = await prisma.user.findMany({
      where: { role: UserRole.PATIENT, ...(isConsultant ? consultantPatientWhere(req) : { status: AccountStatus.ACTIVE, deactivatedAt: null }) },
      select: patientSelect, orderBy: [{ displayName: 'asc' }, { id: 'asc' }],
    });
    res.json({ patients });
  } catch (error) { next(error); }
});

outcomeMeasuresRouter.get('/', requireMeasureReader, async (req, res, next) => {
  try {
    for (const key of ['search', 'patientId', 'instrument', 'from', 'to', 'page', 'pageSize']) if (req.query[key] !== undefined && typeof req.query[key] !== 'string') throw new InputError(`${key} must be a single value.`);
    const search = typeof req.query.search === 'string' ? req.query.search.trim() : '';
    const patientId = typeof req.query.patientId === 'string' && req.query.patientId ? req.query.patientId : undefined;
    const instrument = typeof req.query.instrument === 'string' && req.query.instrument ? req.query.instrument : undefined;
    const page = req.query.page === undefined ? 1 : Number(req.query.page), pageSize = req.query.pageSize === undefined ? 10 : Number(req.query.pageSize);
    if (search.length > 120 || (patientId && !isUuid(patientId)) || (instrument && !instrumentKeys.includes(instrument as InstrumentKey)) || !Number.isInteger(page) || page < 1 || page > 1_000_000 || !Number.isInteger(pageSize) || pageSize < 1 || pageSize > 100) throw new InputError('Choose valid search, filters, and pagination values.');
    const from = req.query.from ? parseDate(req.query.from, 'start date') : undefined;
    const to = req.query.to ? parseDate(req.query.to, 'end date', true) : undefined;
    if (from && to && from > to) throw new InputError('Start date must be on or before end date.');
    const isConsultant = req.auth!.user.role === UserRole.CONSULTANT;
    const where: Prisma.OutcomeMeasureWhereInput = {
      ...(patientId ? { patientId } : {}), ...(instrument ? { instrument } : {}),
      ...(from || to ? { measuredAt: { ...(from ? { gte: from } : {}), ...(to ? { lte: to } : {}) } } : {}),
      ...(isConsultant ? { patient: { is: consultantPatientWhere(req) } } : {}),
      ...(search ? { OR: [
        { instrument: { contains: search } }, { notes: { contains: search } },
        { patient: { is: { displayName: { contains: search } } } },
      ] } : {}),
    };
    const [items, total] = await prisma.$transaction([
      prisma.outcomeMeasure.findMany({ where, select: listSelect, orderBy: [{ measuredAt: 'desc' }, { id: 'desc' }], skip: (page - 1) * pageSize, take: pageSize }),
      prisma.outcomeMeasure.count({ where }),
    ]);
    res.json({ items, total, page, pageSize, totalPages: Math.ceil(total / pageSize) });
  } catch (error) { if (error instanceof InputError) res.status(400).json({ error: error.message }); else next(error); }
});

outcomeMeasuresRouter.get('/:id', requireMeasureReader, async (req, res, next) => {
  try {
    if (!isUuid(req.params.id)) { res.status(400).json({ error: 'Invalid outcome assessment ID.' }); return; }
    const isConsultant = req.auth!.user.role === UserRole.CONSULTANT;
    const assessment = await prisma.outcomeMeasure.findFirst({ where: { id: req.params.id, ...(isConsultant ? { patient: { is: consultantPatientWhere(req) } } : {}) }, include: measureInclude });
    if (!assessment) { res.status(404).json({ error: 'Outcome assessment not found.' }); return; }
    const history = await prisma.outcomeMeasure.findMany({
      where: { patientId: assessment.patientId, instrument: assessment.instrument, instrumentVersion: assessment.instrumentVersion,
        ...(isConsultant ? { patient: { is: consultantPatientWhere(req) } } : {}) },
      select: { id: true, instrument: true, instrumentVersion: true, score: true, maximumScore: true, scoreUnit: true, measuredAt: true, scoreDetails: true },
      orderBy: [{ measuredAt: 'asc' }, { id: 'asc' }],
    });
    res.json({ assessment, history });
  } catch (error) { next(error); }
});

outcomeMeasuresRouter.post('/', requirePhysiotherapist, requireSameOrigin, requireCsrf, async (req, res, next) => {
  try {
    const input = parseInput(req.body, false), calculated = calculate(input);
    const result = await prisma.$transaction(async (tx) => {
      await tx.$queryRaw<Array<{ id: string }>>`SELECT id FROM users WHERE id = ${input.patientId!} FOR UPDATE`;
      const patient = await tx.user.findFirst({ where: { id: input.patientId!, role: UserRole.PATIENT, status: AccountStatus.ACTIVE, deactivatedAt: null }, select: { id: true } });
      if (!patient) throw new InputError('Choose an active patient.');
      const assessment = await tx.outcomeMeasure.create({ data: {
        patientId: patient.id, authorId: req.auth!.user.id, instrument: input.instrument!, instrumentVersion: '1.0',
        score: calculated.score, maximumScore: calculated.maximumScore, scoreUnit: calculated.scoreUnit,
        scoreDetails: calculated.scoreDetails, notes: input.notes ?? null, measuredAt: input.assessmentDate!,
      }, include: measureInclude });
      await tx.auditLog.create({ data: { ...auditData(req), subjectPatientId: patient.id, action: 'OUTCOME_MEASURE_CREATED', targetType: 'OUTCOME_MEASURE', targetId: assessment.id, details: { instrument: assessment.instrument } } });
      await notifyPatientCareTeam(tx, patient.id, { sourceType: 'OUTCOME_MEASURE_CREATED', sourceId: assessment.id, type: NotificationType.CLINICAL_UPDATE, title: 'Outcome assessment created', body: 'An outcome assessment was added to this patient record.', resourceType: 'OUTCOME_MEASURE', resourceId: assessment.id });
      return assessment;
    }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
    res.status(201).json({ assessment: result });
  } catch (error) {
    if (error instanceof InputError) res.status(400).json({ error: error.message });
    else if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2034') res.status(409).json({ error: 'The patient record changed concurrently. Refresh and try again.' });
    else next(error);
  }
});

outcomeMeasuresRouter.patch('/:id', requirePhysiotherapist, requireSameOrigin, requireCsrf, async (req, res, next) => {
  try {
    if (!isUuid(req.params.id)) { res.status(400).json({ error: 'Invalid outcome assessment ID.' }); return; }
    const input = parseInput(req.body, true);
    if (!Object.keys(input).length) throw new InputError('Enter at least one field to update.');
    const updated = await prisma.$transaction(async (tx) => {
      const id = req.params.id as string;
      await tx.$queryRaw<Array<{ id: string }>>`SELECT id FROM outcome_measures WHERE id = ${id} FOR UPDATE`;
      const current = await tx.outcomeMeasure.findUnique({ where: { id } });
      if (!current) return null;
      const instrument = input.instrument ?? current.instrument as InstrumentKey;
      const details = input.answers !== undefined || input.instrument !== undefined ? scoreAnswers(instrument, input.answers ?? ((current.scoreDetails as { answers?: Array<number | null> } | null)?.answers ?? [])) : undefined;
      if (!details && input.assessmentDate === undefined && input.notes === undefined) throw new InputError('Update the assessment date, responses, measure, or notes.');
      const assessment = await tx.outcomeMeasure.update({ where: { id }, data: {
        ...(input.instrument !== undefined ? { instrument: input.instrument, instrumentVersion: '1.0' } : {}),
        ...(input.assessmentDate !== undefined ? { measuredAt: input.assessmentDate } : {}),
        ...(input.notes !== undefined ? { notes: input.notes } : {}),
        ...(details ? { score: details.score, maximumScore: details.maximumScore, scoreUnit: details.scoreUnit, scoreDetails: details.scoreDetails } : {}),
      }, include: measureInclude });
      await tx.auditLog.create({ data: { ...auditData(req), subjectPatientId: assessment.patientId, action: 'OUTCOME_MEASURE_UPDATED', targetType: 'OUTCOME_MEASURE', targetId: assessment.id, details: { fields: Object.keys(input) } } });
      return assessment;
    }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
    if (!updated) { res.status(404).json({ error: 'Outcome assessment not found.' }); return; }
    res.json({ assessment: updated });
  } catch (error) {
    if (error instanceof InputError) res.status(400).json({ error: error.message });
    else if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2034') res.status(409).json({ error: 'The assessment changed concurrently. Refresh and try again.' });
    else next(error);
  }
});
