import cors from 'cors';
import express from 'express';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { env } from './config/env.js';
import { healthRouter } from './routes/health.js';
import { authRouter } from './routes/auth.js';
import { patientsRouter } from './routes/patients.js';
import { consultantsRouter } from './routes/consultants.js';
import { assignmentsRouter } from './routes/assignments.js';
import { assessmentsRouter } from './routes/assessments.js';
import { reportsRouter } from './routes/reports.js';
import { exercisePlansRouter } from './routes/exercise-plans.js';
import { dashboardRouter } from './routes/dashboard.js';
import { clinicalNotesRouter } from './routes/clinical-notes.js';
import { outcomeMeasuresRouter } from './routes/outcome-measures.js';
import { notificationsRouter } from './routes/notifications.js';
import { consultantDashboardRouter } from './routes/consultant-dashboard.js';
import { patientWorkspaceRouter } from './routes/patient-workspace.js';
import { logServerError } from './lib/server-error.js';

const app = express();
const currentDir = path.dirname(fileURLToPath(import.meta.url));

app.disable('x-powered-by');
app.use(cors({ origin: env.clientOrigin, credentials: true }));
app.use(express.json({ limit: '1mb' }));
app.use('/api/auth', authRouter);
app.use('/api/patients', patientsRouter);
app.use('/api/consultants', consultantsRouter);
app.use('/api/assignments', assignmentsRouter);
app.use('/api/assessments', assessmentsRouter);
app.use('/api/reports', reportsRouter);
app.use('/api/exercise-plans', exercisePlansRouter);
app.use('/api/dashboard', dashboardRouter);
app.use('/api/clinical-notes', clinicalNotesRouter);
app.use('/api/outcome-measures', outcomeMeasuresRouter);
app.use('/api/notifications', notificationsRouter);
app.use('/api/consultant-dashboard', consultantDashboardRouter);
app.use('/api/patient', patientWorkspaceRouter);
app.use('/api/health', healthRouter);

if (env.nodeEnv !== 'production') {
  const clientBuild = path.resolve(currentDir, '../../client/dist');
  const clientIndex = path.join(clientBuild, 'index.html');
  if (existsSync(clientIndex)) {
    app.use(express.static(clientBuild, { index: false, maxAge: '1d' }));
    app.get('*', (request, response, next) => {
      if (request.path.startsWith('/api/')) {
        response.status(404).json({ error: 'API route not found' });
        return;
      }
      response.sendFile(clientIndex, (error) => {
        if (error) next(error);
      });
    });
  }
}

app.use((_request, response) => {
  response.status(404).json({ error: 'Route not found' });
});

app.use((error: unknown, _request: express.Request, response: express.Response, _next: express.NextFunction) => {
  logServerError('request.failed', error);
  if (response.headersSent) return;
  response.status(500).json({ error: 'An unexpected error occurred' });
});

export default app;
