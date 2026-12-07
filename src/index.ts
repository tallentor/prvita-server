import app from './app.js';
import { env, startupEnvDiagnostic } from './config/env.js';

console.info('[startup] Prisma datasource environment', startupEnvDiagnostic);

const server = app.listen(env.port, () => {
  console.log(`Prvita API listening on port ${env.port} (${env.nodeEnv})`);
});

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => {
    server.close(() => process.exit(0));
  });
}
