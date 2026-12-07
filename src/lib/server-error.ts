type ErrorDetails = {
  name: string;
  message: string;
  stack?: string;
  prismaCode?: string;
};

function redactDiagnostic(value: string): string {
  let redacted = value
    .replace(/\b[a-z][a-z0-9+.-]*:\/\/[^\s"'<>]+/gi, '[REDACTED CONNECTION STRING]')
    .replace(/\b(cookie|set-cookie|authorization|proxy-authorization)\s*([=:])\s*[^\r\n]*/gi, '$1$2[REDACTED]')
    .replace(/\b(password|passwd|pwd|token|secret|api[_ -]?key|session(?:[_ -]?token)?|csrf(?:[_ -]?token)?)\s*([=:])\s*[^\s,;]+/gi, '$1$2[REDACTED]');

  // Remove configured credential values if an upstream error embeds them in
  // its message or stack, without ever including the values in the log record.
  for (const [key, secret] of Object.entries(process.env)) {
    if (!secret || !/(?:DATABASE_URL|PASSWORD|PASSWD|TOKEN|SECRET|API_KEY|SMTP|MAIL|CREDENTIAL|AUTH)/i.test(key)) continue;
    redacted = redacted.split(secret).join('[REDACTED]');
  }

  return redacted;
}

function errorDetails(error: unknown): ErrorDetails {
  const details: ErrorDetails = {
    name: error instanceof Error ? error.name : 'UnknownError',
    message: error instanceof Error ? error.message : String(error),
  };

  if (error instanceof Error && error.stack) details.stack = error.stack;
  if (typeof error === 'object' && error !== null && 'code' in error) {
    const code = error.code;
    if (typeof code === 'string' && /^P\d{4}$/.test(code)) details.prismaCode = code;
  }

  return {
    name: redactDiagnostic(details.name),
    message: redactDiagnostic(details.message),
    ...(details.stack ? { stack: redactDiagnostic(details.stack) } : {}),
    ...(details.prismaCode ? { prismaCode: redactDiagnostic(details.prismaCode) } : {}),
  };
}

export function logServerError(event: string, error: unknown): void {
  console.error(JSON.stringify({
    level: 'error',
    event,
    error: errorDetails(error),
    timestamp: new Date().toISOString(),
  }));
}
