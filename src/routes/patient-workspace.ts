import { ExercisePlanStatus, Prisma } from '@prisma/client';
import { Router, type Request } from 'express';
import { requireAuth, requireCsrf, requirePatient, requireSameOrigin } from '../auth/middleware.js';
import { prisma } from '../lib/prisma.js';

export const patientWorkspaceRouter = Router();
patientWorkspaceRouter.use(requireAuth, requirePatient);

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
class InputError extends Error {}
const auditData = (req: Request) => ({ actorId: req.auth!.user.id, subjectPatientId: req.auth!.user.id, ipAddress: req.ip?.slice(0, 45) ?? null, userAgent: req.get('user-agent')?.slice(0, 512) ?? null });

patientWorkspaceRouter.get('/exercise-plans', async (req, res, next) => {
  try {
    const plans = await prisma.exercisePlan.findMany({
      where: { patientId: req.auth!.user.id, status: ExercisePlanStatus.PUBLISHED, archivedAt: null },
      orderBy: [{ startsOn: 'asc' }, { publishedAt: 'desc' }],
      include: {
        exercises: {
          orderBy: { position: 'asc' },
          include: { checkIns: { where: { patientId: req.auth!.user.id }, orderBy: { completedAt: 'desc' } } },
        },
      },
    });
    res.json({ plans });
  } catch (error) { next(error); }
});

patientWorkspaceRouter.get('/check-ins', async (req, res, next) => {
  try {
    const checkIns = await prisma.exerciseCheckIn.findMany({
      where: { patientId: req.auth!.user.id }, orderBy: { completedAt: 'desc' },
      include: { exercise: { select: { id: true, name: true, plan: { select: { title: true } } } } },
    });
    res.json({ checkIns });
  } catch (error) { next(error); }
});

patientWorkspaceRouter.post('/exercise-plans/:planId/check-ins', requireSameOrigin, requireCsrf, async (req, res, next) => {
  try {
    const { planId } = req.params;
    if (!uuid.test(planId)) { res.status(400).json({ error: 'Invalid exercise plan ID.' }); return; }
    const body: unknown = req.body;
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new InputError('Enter valid check-in details.');
    const raw = body as Record<string, unknown>;
    const allowed = new Set(['exerciseId', 'completedSets', 'completedRepetitions', 'painScore', 'patientComment']);
    if (Object.keys(raw).some((key) => !allowed.has(key)) || typeof raw.exerciseId !== 'string' || !uuid.test(raw.exerciseId)) throw new InputError('Choose a valid exercise.');
    const optionalNumber = (key: string, min: number, max: number): number | null => {
      const value = raw[key];
      if (value === undefined || value === null || value === '') return null;
      if (!Number.isInteger(value) || (value as number) < min || (value as number) > max) throw new InputError(`Enter a valid ${key === 'painScore' ? 'pain score' : key === 'completedSets' ? 'set count' : 'repetition count'}.`);
      return value as number;
    };
    const completedSets = optionalNumber('completedSets', 0, 65535);
    const completedRepetitions = optionalNumber('completedRepetitions', 0, 65535);
    const painScore = optionalNumber('painScore', 0, 10);
    let patientComment: string | null = null;
    if (raw.patientComment !== undefined && raw.patientComment !== null) {
      if (typeof raw.patientComment !== 'string' || raw.patientComment.length > 5000) throw new InputError('Comments must be 5000 characters or fewer.');
      patientComment = raw.patientComment.trim() || null;
    }
    const checkIn = await prisma.$transaction(async (tx) => {
      const exercise = await tx.exercise.findFirst({
        where: { id: raw.exerciseId as string, planId, patientId: req.auth!.user.id, plan: { is: { patientId: req.auth!.user.id, status: ExercisePlanStatus.PUBLISHED, archivedAt: null } } },
        select: { id: true, planId: true },
      });
      if (!exercise) return null;
      const created = await tx.exerciseCheckIn.create({ data: { patientId: req.auth!.user.id, planId: exercise.planId, exerciseId: exercise.id, completedSets, completedRepetitions, painScore, patientComment }, include: { exercise: { select: { id: true, name: true } } } });
      await tx.auditLog.create({ data: { ...auditData(req), action: 'EXERCISE_CHECK_IN_CREATED', targetType: 'EXERCISE_CHECK_IN', targetId: created.id, details: { planId, exerciseId: exercise.id, painScore } } });
      return created;
    }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
    if (!checkIn) { res.status(404).json({ error: 'Exercise not found in an available plan.' }); return; }
    res.status(201).json({ checkIn });
  } catch (error) {
    if (error instanceof InputError) res.status(400).json({ error: error.message });
    else if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2034') res.status(409).json({ error: 'The exercise plan changed. Refresh and try again.' });
    else next(error);
  }
});
