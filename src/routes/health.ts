import { Router } from 'express';
import { prisma } from '../lib/prisma.js';
import { logServerError } from '../lib/server-error.js';

export const healthRouter = Router();

healthRouter.get('/', async (_request, response) => {
  try {
    await prisma.$queryRaw`SELECT 1`;
    response.status(200).json({
      status: 'ok',
      service: 'onephysio-api',
      timestamp: new Date().toISOString(),
    });
  } catch (error) {
    logServerError('health.database_check_failed', error);
    response.status(503).json({
      status: 'unavailable',
      service: 'onephysio-api',
      timestamp: new Date().toISOString(),
    });
  }
});
