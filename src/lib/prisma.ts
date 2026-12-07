import { Prisma, PrismaClient } from '@prisma/client';

function datasourceDiagnostic(value: string | undefined) {
  if (!value) return { exists: false, scheme: 'undefined', parsesAsUrl: false };

  let parsed: URL | undefined;
  try {
    parsed = new URL(value);
  } catch {
    // Keep diagnostics limited to non-secret URL shape information.
  }

  return {
    exists: true,
    scheme: /^([a-z][a-z\d+.-]*):/i.exec(value)?.[1]?.toLowerCase() ?? 'invalid',
    parsesAsUrl: parsed !== undefined,
    hasHost: Boolean(parsed?.hostname),
    hasDatabasePath: Boolean(parsed?.pathname && parsed.pathname !== '/'),
    hasWhitespace: /\s/.test(value),
    hasMalformedPercentEncoding: /%(?![a-f\d]{2})/i.test(value),
  };
}

// This runs immediately before construction, allowing comparison with the
// startup environment diagnostic without ever logging credentials or the URL.
console.info('[startup] Prisma client datasource', {
  provider: 'mysql',
  prismaClientVersion: Prisma.prismaVersion.client,
  datasource: datasourceDiagnostic(process.env.DATABASE_URL),
  datasourceOverrideProvided: false,
});

export const prisma = new PrismaClient();

// These fields are used only for startup diagnostics and are Prisma internals,
// so describe their narrow runtime shape locally instead of relying on them
// being present in Prisma's public TypeScript declarations.
const prismaInternals = prisma as unknown as {
  _engine?: { constructor?: { name?: string } };
  _engineConfig: { adapter?: unknown; overrideDatasources?: { db?: { url?: string } } };
};
const prismaVersion = Prisma.prismaVersion as typeof Prisma.prismaVersion & { engine?: string };

export function isInspectedPrismaInstance(candidate: unknown): boolean {
  return candidate === prisma;
}

function runtimeEngineClass(client: PrismaClient): string {
  return (client as unknown as typeof prismaInternals)._engine?.constructor?.name ?? 'unknown';
}

console.info('[startup] Prisma runtime identity', {
  clientEntry: import.meta.resolve('@prisma/client'),
  clientVersion: Prisma.prismaVersion.client,
  engineVersion: prismaVersion.engine,
  engineClass: runtimeEngineClass(prisma),
  adapterConfigured: Boolean(prismaInternals._engineConfig.adapter),
  datasourceOverrideConfigured: Boolean(prismaInternals._engineConfig.overrideDatasources?.db?.url),
});
