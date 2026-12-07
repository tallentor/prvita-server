import { AccountStatus, AssignmentStatus, Prisma, UserRole } from '@prisma/client';
import { Router } from 'express';
import { requireAuth } from '../auth/middleware.js';
import { prisma } from '../lib/prisma.js';

export const consultantDashboardRouter = Router();
consultantDashboardRouter.use(requireAuth);

class InputError extends Error {}
function requireConsultant(req: import('express').Request, res: import('express').Response, next: import('express').NextFunction) {
  if (req.auth?.user.role !== UserRole.CONSULTANT) { res.status(403).json({ error: 'Consultant access required.' }); return; }
  next();
}

consultantDashboardRouter.get('/', requireConsultant, async (req, res, next) => {
  try {
    if (req.query.search !== undefined && typeof req.query.search !== 'string') throw new InputError('Search must be a single value.');
    for (const key of ['page', 'pageSize']) if (req.query[key] !== undefined && typeof req.query[key] !== 'string') throw new InputError(`${key} must be a single value.`);
    const search = typeof req.query.search === 'string' ? req.query.search.trim() : '';
    const page = req.query.page === undefined ? 1 : Number(req.query.page);
    const pageSize = req.query.pageSize === undefined ? 10 : Number(req.query.pageSize);
    if (search.length > 120 || !Number.isInteger(page) || page < 1 || page > 1_000_000 || !Number.isInteger(pageSize) || pageSize < 1 || pageSize > 100) throw new InputError('Choose valid search and pagination values.');

    const consultantId = req.auth!.user.id;
    const eligiblePatient: Prisma.UserWhereInput = { deactivatedAt: null, status: AccountStatus.ACTIVE };
    const activeAssignmentWhere: Prisma.ConsultantPatientAssignmentWhereInput = { consultantId, status: AssignmentStatus.ACTIVE };
    const authorizedPatient: Prisma.UserWhereInput = { ...eligiblePatient, assignmentsAsPatient: { some: activeAssignmentWhere } };
    const assignedPatientWhere: Prisma.ConsultantPatientAssignmentWhereInput = { ...activeAssignmentWhere, patient: { is: authorizedPatient } };
    const searchWhere: Prisma.ConsultantPatientAssignmentWhereInput = search ? { patient: { is: { ...authorizedPatient, OR: [{ displayName: { contains: search } }, { email: { contains: search } }] } } } : {};
    const [assignments, totalAssignedPatients, activeAssignedPatients, unreadNotifications, patientTotal] = await Promise.all([
      prisma.consultantPatientAssignment.findMany({
        where: {
          ...assignedPatientWhere,
          ...searchWhere,
        },
        select: { id: true, assignedAt: true, patient: { select: { id: true, displayName: true, email: true, status: true } } },
        orderBy: [{ assignedAt: 'desc' }, { id: 'desc' }],
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
      prisma.consultantPatientAssignment.count({ where: { ...activeAssignmentWhere, patient: { is: { deactivatedAt: null, status: { not: AccountStatus.DEACTIVATED } } } } }),
      prisma.consultantPatientAssignment.count({ where: assignedPatientWhere }),
      prisma.notification.count({ where: { userId: consultantId, readAt: null } }),
      prisma.consultantPatientAssignment.count({ where: { ...assignedPatientWhere, ...searchWhere } }),
    ]);

    const assignedPatients = await prisma.consultantPatientAssignment.findMany({
      where: assignedPatientWhere, select: { patientId: true },
    });
    const allPatientIds = assignedPatients.map(({ patientId }) => patientId);
    const pagePatientIds = assignments.map(({ patient }) => patient.id);
    const since = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
    const noteScope: Prisma.ClinicalNoteWhereInput = { patientId: { in: allPatientIds }, patient: { is: authorizedPatient } };
    const outcomeScope: Prisma.OutcomeMeasureWhereInput = { patientId: { in: allPatientIds }, patient: { is: authorizedPatient } };
    const pageNoteScope: Prisma.ClinicalNoteWhereInput = { patientId: { in: pagePatientIds }, patient: { is: authorizedPatient } };
    const pageOutcomeScope: Prisma.OutcomeMeasureWhereInput = { patientId: { in: pagePatientIds }, patient: { is: authorizedPatient } };
    const [recentNoteCount, recentOutcomeCount, notes, outcomes, latestNotes, latestOutcomes] = await Promise.all([
      prisma.clinicalNote.count({ where: { ...noteScope, sessionDate: { gte: since } } }),
      prisma.outcomeMeasure.count({ where: { ...outcomeScope, measuredAt: { gte: since } } }),
      prisma.clinicalNote.findMany({ where: noteScope, select: { id: true, patientId: true, title: true, category: true, sessionDate: true, patient: { select: { displayName: true } } }, orderBy: [{ sessionDate: 'desc' }, { id: 'desc' }], take: 8 }),
      prisma.outcomeMeasure.findMany({ where: outcomeScope, select: { id: true, patientId: true, instrument: true, measuredAt: true, patient: { select: { displayName: true } } }, orderBy: [{ measuredAt: 'desc' }, { id: 'desc' }], take: 8 }),
      prisma.clinicalNote.groupBy({ by: ['patientId'], where: pageNoteScope, _max: { sessionDate: true } }),
      prisma.outcomeMeasure.groupBy({ by: ['patientId'], where: pageOutcomeScope, _max: { measuredAt: true } }),
    ]);

    const latestByPatient = new Map<string, { type: string; date: Date }>();
    for (const item of latestNotes) if (item._max.sessionDate) latestByPatient.set(item.patientId, { type: 'Clinical note', date: item._max.sessionDate });
    for (const item of latestOutcomes) if (item._max.measuredAt) {
      const current = latestByPatient.get(item.patientId);
      if (!current || item._max.measuredAt > current.date) latestByPatient.set(item.patientId, { type: 'Outcome measure', date: item._max.measuredAt });
    }
    const recentUpdates = [
      ...notes.map((note) => ({ id: `note:${note.id}`, patientId: note.patientId, patientName: note.patient.displayName, type: 'Clinical note', summary: note.title || note.category || 'Clinical note recorded', occurredAt: note.sessionDate })),
      ...outcomes.map((outcome) => ({ id: `outcome:${outcome.id}`, patientId: outcome.patientId, patientName: outcome.patient.displayName, type: 'Outcome measure', summary: `${outcome.instrument.replaceAll('_', ' ')} recorded`, occurredAt: outcome.measuredAt })),
    ].sort((a, b) => b.occurredAt.getTime() - a.occurredAt.getTime()).slice(0, 8);

    res.json({
      metrics: { totalAssignedPatients, activeAssignedPatients, recentClinicalUpdates: recentNoteCount + recentOutcomeCount, unreadNotifications },
      patients: assignments.map(({ id, assignedAt, patient }) => ({ ...patient, assignmentId: id, assignedAt, latestClinicalUpdate: latestByPatient.get(patient.id) ?? null })),
      patientTotal, page, pageSize, totalPages: Math.ceil(patientTotal / pageSize),
      recentUpdates,
    });
  } catch (error) {
    if (error instanceof InputError) res.status(400).json({ error: error.message }); else next(error);
  }
});

consultantDashboardRouter.get('/patients/:patientId', requireConsultant, async (req, res, next) => {
  try {
    const patientId = req.params.patientId;
    if (typeof patientId !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(patientId)) { res.status(400).json({ error: 'Invalid patient ID.' }); return; }
    const assignment = await prisma.consultantPatientAssignment.findFirst({
      where: {
        consultantId: req.auth!.user.id, patientId, status: AssignmentStatus.ACTIVE,
        patient: { is: { status: AccountStatus.ACTIVE, deactivatedAt: null, assignmentsAsPatient: { some: { consultantId: req.auth!.user.id, status: AssignmentStatus.ACTIVE } } } },
      },
      select: { id: true, assignedAt: true, patient: { select: { id: true, displayName: true, email: true, status: true } } },
    });
    if (!assignment) { res.status(404).json({ error: 'Assigned patient not found.' }); return; }
    const [note, outcome] = await Promise.all([
      prisma.clinicalNote.findFirst({ where: { patientId, patient: { is: { status: AccountStatus.ACTIVE, deactivatedAt: null, assignmentsAsPatient: { some: { consultantId: req.auth!.user.id, status: AssignmentStatus.ACTIVE } } } } }, select: { title: true, category: true, sessionDate: true }, orderBy: [{ sessionDate: 'desc' }, { id: 'desc' }] }),
      prisma.outcomeMeasure.findFirst({ where: { patientId, patient: { is: { status: AccountStatus.ACTIVE, deactivatedAt: null, assignmentsAsPatient: { some: { consultantId: req.auth!.user.id, status: AssignmentStatus.ACTIVE } } } } }, select: { instrument: true, measuredAt: true }, orderBy: [{ measuredAt: 'desc' }, { id: 'desc' }] }),
    ]);
    const latestClinicalUpdate = [
      note ? { type: 'Clinical note', date: note.sessionDate, summary: note.title || note.category || 'Clinical note recorded' } : null,
      outcome ? { type: 'Outcome measure', date: outcome.measuredAt, summary: `${outcome.instrument.replaceAll('_', ' ')} recorded` } : null,
    ].filter((item): item is { type: string; date: Date; summary: string } => item !== null).sort((a, b) => b.date.getTime() - a.date.getTime())[0] ?? null;
    res.json({ patient: assignment.patient, assignmentId: assignment.id, assignedAt: assignment.assignedAt, latestClinicalUpdate });
  } catch (error) { next(error); }
});
