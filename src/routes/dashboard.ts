import { AccountStatus, AssignmentStatus, ClinicalRecordStatus, UserRole } from '@prisma/client';
import { Router } from 'express';
import { requireAuth, requirePhysiotherapist } from '../auth/middleware.js';
import { prisma } from '../lib/prisma.js';

export const dashboardRouter = Router();
dashboardRouter.use(requireAuth, requirePhysiotherapist);

dashboardRouter.get('/overview', async (_request, response, next) => {
  try {
    const [totalPatients, activeConsultants, activeAssignments, pendingReviews, recentPatients, recentActivity] = await Promise.all([
      prisma.user.count({ where: { role: UserRole.PATIENT, status: { not: AccountStatus.DEACTIVATED } } }),
      prisma.user.count({ where: { role: UserRole.CONSULTANT, status: AccountStatus.ACTIVE, deactivatedAt: null } }),
      prisma.consultantPatientAssignment.count({ where: { status: AssignmentStatus.ACTIVE } }),
      prisma.clinicalAssessment.count({ where: { status: ClinicalRecordStatus.DRAFT } }),
      prisma.user.findMany({
        where: { role: UserRole.PATIENT, status: { not: AccountStatus.DEACTIVATED } },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: 5,
        select: {
          id: true, displayName: true, email: true, status: true, createdAt: true, updatedAt: true,
          assignmentsAsPatient: {
            where: { status: AssignmentStatus.ACTIVE }, take: 1,
            orderBy: { assignedAt: 'desc' }, select: { consultant: { select: { displayName: true } } },
          },
          auditEventsForPatient: { take: 1, orderBy: { occurredAt: 'desc' }, select: { occurredAt: true } },
        },
      }),
      prisma.auditLog.findMany({
        orderBy: [{ occurredAt: 'desc' }, { id: 'desc' }], take: 6,
        select: {
          id: true, action: true, occurredAt: true,
          actor: { select: { displayName: true } },
          subjectPatient: { select: { displayName: true } },
        },
      }),
    ]);

    response.json({
      metrics: { totalPatients, activeConsultants, activeAssignments, pendingReviews },
      recentPatients: recentPatients.map((patient) => ({
        id: patient.id,
        displayName: patient.displayName,
        email: patient.email,
        status: patient.status,
        careTeam: patient.assignmentsAsPatient[0]?.consultant.displayName ?? null,
        lastActivityAt: patient.auditEventsForPatient[0]?.occurredAt ?? patient.updatedAt,
      })),
      recentActivity,
    });
  } catch (error) { next(error); }
});
