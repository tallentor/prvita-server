import { AccountStatus, AssignmentStatus, NotificationType, PatientPublicationStatus, Prisma, UserRole } from '@prisma/client';
import { Router, type Request, type Response, type NextFunction } from 'express';
import { requireAuth, requireCsrf, requirePhysiotherapist, requireSameOrigin } from '../auth/middleware.js';
import { prisma } from '../lib/prisma.js';
import { notifyPatientCareTeam } from '../notifications/service.js';

export const clinicalNotesRouter = Router();
clinicalNotesRouter.use(requireAuth);

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const sectionKeys = ['subjective', 'objective', 'clinicalObservations', 'treatmentPerformed', 'patientResponse', 'additionalNotes'] as const;
type NoteSections = Record<(typeof sectionKeys)[number], string>;
type NoteInput = { patientId?: string; title?: string | null; category?: string | null; sessionDate?: Date; sections?: NoteSections };
const allowedKeys = new Set(['patientId', 'title', 'category', 'sessionDate', ...sectionKeys]);
const patientSelect = { id: true, displayName: true, email: true, status: true } satisfies Prisma.UserSelect;
const noteInclude = { patient: { select: patientSelect }, author: { select: { id: true, displayName: true, email: true } } } satisfies Prisma.ClinicalNoteInclude;
const noteListSelect = {
  id: true, patientId: true, authorId: true, title: true, body: true, category: true, sessionDate: true,
  status: true, createdAt: true, updatedAt: true,
  patient: { select: patientSelect }, author: { select: { id: true, displayName: true, email: true } },
} satisfies Prisma.ClinicalNoteSelect;
class InputError extends Error {}
class ConflictError extends Error {}
const isUuid = (value: unknown): value is string => typeof value === 'string' && uuid.test(value);
const auditData = (req: Request) => ({ actorId: req.auth!.user.id, ipAddress: req.ip?.slice(0, 45) ?? null, userAgent: req.get('user-agent')?.slice(0, 512) ?? null });

function parseDate(value: unknown, label: string): Date {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) throw new InputError(`Enter a valid ${label}.`);
  const date = new Date(`${value}T00:00:00.000Z`);
  if (Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== value) throw new InputError(`Enter a valid ${label}.`);
  return date;
}

function parseInput(value: unknown, partial: boolean): NoteInput {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new InputError('Enter valid clinical note details.');
  const raw = value as Record<string, unknown>, errors: string[] = [], result: NoteInput = {};
  if (Object.keys(raw).some((key) => !allowedKeys.has(key))) throw new InputError('The request contains unsupported clinical note fields.');
  if (!partial || Object.hasOwn(raw, 'patientId')) {
    if (!isUuid(raw.patientId)) errors.push('Choose a valid patient.'); else result.patientId = raw.patientId;
  }
  if (!partial || Object.hasOwn(raw, 'sessionDate')) {
    try { result.sessionDate = parseDate(raw.sessionDate, 'session date'); } catch { errors.push('Enter a valid session date.'); }
  }
  for (const field of ['title', 'category'] as const) if (!partial || Object.hasOwn(raw, field)) {
    const max = field === 'title' ? 191 : 80;
    if (raw[field] === null || raw[field] === '') result[field] = null;
    else if (typeof raw[field] !== 'string' || raw[field].trim().length > max) errors.push(`${field === 'title' ? 'Title' : 'Category'} must be no longer than ${max} characters.`);
    else result[field] = raw[field].trim() || null;
  }
  if (!partial || sectionKeys.some((key) => Object.hasOwn(raw, key))) {
    const sections = {} as NoteSections;
    for (const key of sectionKeys) {
      const item = raw[key] ?? '';
      if (typeof item !== 'string' || item.length > 15000) errors.push(`Each note section must be text and no longer than 15000 characters.`);
      else sections[key] = item.trim();
    }
    if (partial && sectionKeys.some((key) => !Object.hasOwn(raw, key))) errors.push('Include every note section when updating note content.');
    if (!sectionKeys.some((key) => sections[key]?.length)) errors.push('Enter at least one clinical finding or note.');
    result.sections = sections;
  }
  if (errors.length) throw new InputError(errors.join(' '));
  return result;
}

function encodeSections(sections: NoteSections): string {
  return JSON.stringify({ format: 'onephysio-clinical-note-v1', sections });
}

function decodeSections(body: string): NoteSections {
  try {
    const parsed: unknown = JSON.parse(body);
    if (parsed && typeof parsed === 'object' && 'format' in parsed && parsed.format === 'onephysio-clinical-note-v1' && 'sections' in parsed) {
      const source = parsed.sections;
      if (source && typeof source === 'object') return Object.fromEntries(sectionKeys.map((key) => [key, typeof (source as Record<string, unknown>)[key] === 'string' ? (source as Record<string, string>)[key] : ''])) as NoteSections;
    }
  } catch { /* Older notes store plain text in body. */ }
  return { subjective: '', objective: '', clinicalObservations: '', treatmentPerformed: '', patientResponse: '', additionalNotes: body };
}

function serializeNote<T extends { body: string }>(note: T) {
  return { ...note, sections: decodeSections(note.body) };
}

function consultantAssignmentWhere(req: Request): Prisma.UserWhereInput {
  return {
    status: AccountStatus.ACTIVE,
    deactivatedAt: null,
    assignmentsAsPatient: { some: { consultantId: req.auth!.user.id, status: AssignmentStatus.ACTIVE } },
  };
}

function requireNoteReader(req: Request, res: Response, next: NextFunction) {
  if (req.auth?.user.role !== UserRole.PHYSIOTHERAPIST && req.auth?.user.role !== UserRole.CONSULTANT) {
    res.status(403).json({ error: 'Clinical note access is not permitted for this account.' }); return;
  }
  next();
}

clinicalNotesRouter.get('/patients', requirePhysiotherapist, async (_req, res, next) => {
  try {
    const patients = await prisma.user.findMany({ where: { role: UserRole.PATIENT, status: AccountStatus.ACTIVE, deactivatedAt: null }, select: patientSelect, orderBy: [{ displayName: 'asc' }, { id: 'asc' }] });
    res.json({ patients });
  } catch (error) { next(error); }
});

clinicalNotesRouter.get('/', requireNoteReader, async (req, res, next) => {
  try {
    for (const key of ['search', 'patientId', 'from', 'to', 'page', 'pageSize']) if (req.query[key] !== undefined && typeof req.query[key] !== 'string') throw new InputError(`${key} must be a single value.`);
    const search = typeof req.query.search === 'string' ? req.query.search.trim() : '';
    const patientId = typeof req.query.patientId === 'string' && req.query.patientId ? req.query.patientId : undefined;
    const page = req.query.page === undefined ? 1 : Number(req.query.page);
    const pageSize = req.query.pageSize === undefined ? 10 : Number(req.query.pageSize);
    if (search.length > 120 || (patientId && !isUuid(patientId)) || !Number.isInteger(page) || page < 1 || page > 1_000_000 || !Number.isInteger(pageSize) || pageSize < 1 || pageSize > 100) throw new InputError('Choose valid search, filter, and pagination values.');
    const from = req.query.from ? parseDate(req.query.from, 'start date') : undefined;
    const to = req.query.to ? new Date(parseDate(req.query.to, 'end date').getTime() + 86_400_000) : undefined;
    if (from && to && from >= to) throw new InputError('Start date must be on or before the end date.');
    const isConsultant = req.auth!.user.role === UserRole.CONSULTANT;
    const patientWhere: Prisma.UserWhereInput = {
      ...(patientId ? { id: patientId } : {}),
      ...(isConsultant ? consultantAssignmentWhere(req) : {}),
      ...(search ? { displayName: { contains: search } } : {}),
    };
    const where: Prisma.ClinicalNoteWhereInput = {
      ...(patientId || search || isConsultant ? { patient: { is: patientWhere } } : {}),
      ...(from || to ? { sessionDate: { ...(from ? { gte: from } : {}), ...(to ? { lt: to } : {}) } } : {}),
      ...(search ? { OR: [{ title: { contains: search } }, { body: { contains: search } }, { patient: { is: { displayName: { contains: search } } } }] } : {}),
    };
    const [items, total] = await prisma.$transaction([
      prisma.clinicalNote.findMany({ where, select: noteListSelect, orderBy: [{ sessionDate: 'desc' }, { id: 'desc' }], skip: (page - 1) * pageSize, take: pageSize }),
      prisma.clinicalNote.count({ where }),
    ]);
    res.json({ items: items.map(serializeNote), total, page, pageSize, totalPages: Math.ceil(total / pageSize) });
  } catch (error) { if (error instanceof InputError) res.status(400).json({ error: error.message }); else next(error); }
});

clinicalNotesRouter.get('/:id', requireNoteReader, async (req, res, next) => {
  try {
    if (!isUuid(req.params.id)) { res.status(400).json({ error: 'Invalid clinical note ID.' }); return; }
    const isConsultant = req.auth!.user.role === UserRole.CONSULTANT;
    const note = await prisma.clinicalNote.findFirst({
      where: { id: req.params.id, ...(isConsultant ? { patient: { is: consultantAssignmentWhere(req) } } : {}) }, include: noteInclude,
    });
    if (!note) { res.status(404).json({ error: 'Clinical note not found.' }); return; }
    res.json({ note: serializeNote(note) });
  } catch (error) { next(error); }
});

clinicalNotesRouter.post('/', requirePhysiotherapist, requireSameOrigin, requireCsrf, async (req, res, next) => {
  try {
    const input = parseInput(req.body, false);
    const note = await prisma.$transaction(async (tx) => {
      await tx.$queryRaw<Array<{ id: string }>>`SELECT id FROM users WHERE id = ${input.patientId!} FOR UPDATE`;
      const patient = await tx.user.findFirst({ where: { id: input.patientId!, role: UserRole.PATIENT, status: AccountStatus.ACTIVE, deactivatedAt: null }, select: { id: true } });
      if (!patient) throw new InputError('Choose an active patient.');
      const created = await tx.clinicalNote.create({ data: {
        patientId: patient.id, authorId: req.auth!.user.id, title: input.title ?? null, category: input.category ?? null,
        sessionDate: input.sessionDate!, body: encodeSections(input.sections!), status: PatientPublicationStatus.DRAFT,
      }, include: noteInclude });
      await tx.auditLog.create({ data: { ...auditData(req), subjectPatientId: patient.id, action: 'CLINICAL_NOTE_CREATED', targetType: 'CLINICAL_NOTE', targetId: created.id, details: { status: created.status, fields: ['title', 'category', 'sessionDate', ...sectionKeys] } } });
      await notifyPatientCareTeam(tx, patient.id, { sourceType: 'CLINICAL_NOTE_CREATED', sourceId: created.id, type: NotificationType.CLINICAL_UPDATE, title: 'Clinical note created', body: 'A clinical note was added to this patient record.', resourceType: 'CLINICAL_NOTE', resourceId: created.id });
      return created;
    }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
    res.status(201).json({ note: serializeNote(note) });
  } catch (error) {
    if (error instanceof InputError) res.status(400).json({ error: error.message });
    else if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2034') res.status(409).json({ error: 'The patient record changed concurrently. Refresh and try again.' });
    else next(error);
  }
});

clinicalNotesRouter.patch('/:id', requirePhysiotherapist, requireSameOrigin, requireCsrf, async (req, res, next) => {
  try {
    if (!isUuid(req.params.id)) { res.status(400).json({ error: 'Invalid clinical note ID.' }); return; }
    const input = parseInput(req.body, true);
    if (!Object.keys(input).some((key) => key !== 'patientId')) throw new InputError('Enter at least one field to update.');
    const note = await prisma.$transaction(async (tx) => {
      const noteId = req.params.id as string;
      await tx.$queryRaw<Array<{ id: string }>>`SELECT id FROM clinical_notes WHERE id = ${noteId} FOR UPDATE`;
      const current = await tx.clinicalNote.findUnique({ where: { id: noteId } });
      if (!current) return null;
      if (current.status === PatientPublicationStatus.ARCHIVED) throw new ConflictError('Archived clinical notes cannot be edited.');
      const updated = await tx.clinicalNote.update({ where: { id: noteId }, data: {
        ...(input.title !== undefined ? { title: input.title } : {}),
        ...(input.category !== undefined ? { category: input.category } : {}),
        ...(input.sessionDate ? { sessionDate: input.sessionDate } : {}),
        ...(input.sections ? { body: encodeSections(input.sections) } : {}),
      }, include: noteInclude });
      await tx.auditLog.create({ data: { ...auditData(req), subjectPatientId: updated.patientId, action: 'CLINICAL_NOTE_UPDATED', targetType: 'CLINICAL_NOTE', targetId: updated.id, details: { fields: Object.keys(input) } } });
      return updated;
    }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
    if (!note) { res.status(404).json({ error: 'Clinical note not found.' }); return; }
    res.json({ note: serializeNote(note) });
  } catch (error) {
    if (error instanceof InputError) res.status(400).json({ error: error.message });
    else if (error instanceof ConflictError) res.status(409).json({ error: error.message });
    else if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2034') res.status(409).json({ error: 'The clinical note changed concurrently. Refresh and try again.' });
    else next(error);
  }
});
