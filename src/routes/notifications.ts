import { NotificationType, Prisma } from '@prisma/client';
import { Router } from 'express';
import { requireAuth, requireCsrf, requireSameOrigin } from '../auth/middleware.js';
import { prisma } from '../lib/prisma.js';

export const notificationsRouter = Router();
notificationsRouter.use(requireAuth);

class InputError extends Error {}
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const select = {
  id: true, type: true, title: true, body: true, readAt: true, createdAt: true,
  resourceType: true, resourceId: true,
  patient: { select: { id: true, displayName: true } },
} satisfies Prisma.NotificationSelect;

notificationsRouter.get('/summary', async (req, res, next) => {
  try {
    const userId = req.auth!.user.id;
    const [unreadCount, recent] = await prisma.$transaction([
      prisma.notification.count({ where: { userId, readAt: null } }),
      prisma.notification.findMany({ where: { userId }, select, orderBy: { createdAt: 'desc' }, take: 6 }),
    ]);
    res.json({ unreadCount, recent });
  } catch (error) { next(error); }
});

notificationsRouter.get('/', async (req, res, next) => {
  try {
    for (const key of ['search', 'type', 'status', 'page', 'pageSize']) if (req.query[key] !== undefined && typeof req.query[key] !== 'string') throw new InputError(`${key} must be a single value.`);
    const search = typeof req.query.search === 'string' ? req.query.search.trim() : '';
    const type = typeof req.query.type === 'string' ? req.query.type : 'ALL';
    const status = typeof req.query.status === 'string' ? req.query.status : 'ALL';
    const page = req.query.page === undefined ? 1 : Number(req.query.page);
    const pageSize = req.query.pageSize === undefined ? 10 : Number(req.query.pageSize);
    if (search.length > 120 || (type !== 'ALL' && !Object.values(NotificationType).includes(type as NotificationType)) || !['ALL', 'READ', 'UNREAD'].includes(status) || !Number.isInteger(page) || page < 1 || page > 1_000_000 || !Number.isInteger(pageSize) || pageSize < 1 || pageSize > 100) throw new InputError('Choose valid search, filters, and pagination values.');
    const userId = req.auth!.user.id;
    const where: Prisma.NotificationWhereInput = {
      userId,
      ...(type === 'ALL' ? {} : { type: type as NotificationType }),
      ...(status === 'READ' ? { readAt: { not: null } } : status === 'UNREAD' ? { readAt: null } : {}),
      ...(search ? { OR: [
        { title: { contains: search } }, { body: { contains: search } },
        { patient: { is: { displayName: { contains: search } } } },
      ] } : {}),
    };
    const [items, total, unreadCount] = await prisma.$transaction([
      prisma.notification.findMany({ where, select, orderBy: { createdAt: 'desc' }, skip: (page - 1) * pageSize, take: pageSize }),
      prisma.notification.count({ where }),
      prisma.notification.count({ where: { userId, readAt: null } }),
    ]);
    res.json({ items, total, page, pageSize, totalPages: Math.ceil(total / pageSize), unreadCount });
  } catch (error) {
    if (error instanceof InputError) res.status(400).json({ error: error.message }); else next(error);
  }
});

notificationsRouter.post('/read-all', requireSameOrigin, requireCsrf, async (req, res, next) => {
  try {
    const result = await prisma.notification.updateMany({ where: { userId: req.auth!.user.id, readAt: null }, data: { readAt: new Date() } });
    res.json({ updated: result.count, unreadCount: 0 });
  } catch (error) { next(error); }
});

notificationsRouter.patch('/:id/read', requireSameOrigin, requireCsrf, async (req, res, next) => changeReadState(req, res, next, true));
notificationsRouter.patch('/:id/unread', requireSameOrigin, requireCsrf, async (req, res, next) => changeReadState(req, res, next, false));

async function changeReadState(req: import('express').Request, res: import('express').Response, next: import('express').NextFunction, read: boolean) {
  try {
    if (typeof req.params.id !== 'string' || !uuid.test(req.params.id)) { res.status(400).json({ error: 'Invalid notification ID.' }); return; }
    const result = await prisma.notification.updateMany({
      where: { id: req.params.id, userId: req.auth!.user.id, ...(read ? { readAt: null } : { readAt: { not: null } }) },
      data: { readAt: read ? new Date() : null },
    });
    if (!result.count) {
      const exists = await prisma.notification.findFirst({ where: { id: req.params.id, userId: req.auth!.user.id }, select: { id: true } });
      if (!exists) { res.status(404).json({ error: 'Notification not found.' }); return; }
    }
    const unreadCount = await prisma.notification.count({ where: { userId: req.auth!.user.id, readAt: null } });
    res.json({ unreadCount });
  } catch (error) { next(error); }
}
