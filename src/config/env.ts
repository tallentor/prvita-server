import dotenv from 'dotenv';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const databaseUrlWasSetBeforeDotenv = process.env.DATABASE_URL !== undefined;
const configDirectory = path.dirname(fileURLToPath(import.meta.url));
const expectedEnvFile = path.resolve(configDirectory, '../../../.env');
const dotenvResult = dotenv.config({ path: expectedEnvFile });

export const startupEnvDiagnostic = {
  cwd: process.cwd(),
  databaseUrlExists: process.env.DATABASE_URL !== undefined,
  databaseUrlScheme: (() => {
    const value = process.env.DATABASE_URL;
    if (value === undefined || value.length === 0) return 'undefined';
    const scheme = /^([a-z][a-z\d+.-]*):/i.exec(value)?.[1];
    return scheme ? scheme.toLowerCase() : 'invalid';
  })(),
  dotenvLoadedExpectedEnvFile: dotenvResult.error === undefined,
  databaseUrlWasSetBeforeDotenv,
};

function readPort(value: string | undefined): number {
  if (!value) return 3000;
  const port = Number(value);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('PORT must be an integer between 1 and 65535');
  }
  return port;
}

function readSmtpPort(value: string | undefined): number {
  if (!value) return 2525;
  const port = Number(value);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('SMTP_PORT must be an integer between 1 and 65535');
  return port;
}

const appBaseUrl = process.env.APP_BASE_URL?.trim();
if (!appBaseUrl || !/^https?:\/\//i.test(appBaseUrl)) throw new Error('APP_BASE_URL must be an absolute HTTP(S) URL');
const verificationExpiresInHours = Number(process.env.EMAIL_VERIFICATION_EXPIRES_IN ?? 24);
if (!Number.isInteger(verificationExpiresInHours) || verificationExpiresInHours < 1 || verificationExpiresInHours > 168) throw new Error('EMAIL_VERIFICATION_EXPIRES_IN must be an integer from 1 to 168');
const mailHost = process.env.MAIL_HOST?.trim() ?? '';
const mailUsername = process.env.MAIL_USERNAME ?? '';
const mailPassword = process.env.MAIL_PASSWORD ?? '';
const mailFromAddress = process.env.MAIL_FROM_ADDRESS?.trim() ?? '';
const mailFromName = process.env.MAIL_FROM_NAME?.trim() ?? 'Prvita';
const emailVerificationPath = process.env.EMAIL_VERIFICATION_PATH?.trim() || '/verify-email';
if (!mailHost || !mailUsername || !mailPassword || !mailFromAddress) throw new Error('MAIL_HOST, MAIL_USERNAME, MAIL_PASSWORD, and MAIL_FROM_ADDRESS are required');
if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(mailFromAddress)) throw new Error('MAIL_FROM_ADDRESS must be a valid email address');
if (!emailVerificationPath.startsWith('/') || emailVerificationPath.startsWith('//')) throw new Error('EMAIL_VERIFICATION_PATH must be an absolute path on the application domain');

export const env = {
  nodeEnv: process.env.NODE_ENV ?? 'development',
  port: readPort(process.env.PORT),
  clientOrigin: process.env.CLIENT_ORIGIN ?? 'http://localhost:5173',
  appBaseUrl: appBaseUrl.replace(/\/$/, ''),
  emailVerificationPath,
  emailVerificationExpiresInHours: verificationExpiresInHours,
  smtp: {
    host: mailHost,
    port: readSmtpPort(process.env.MAIL_PORT),
    secure: false,
    user: mailUsername,
    password: mailPassword,
    from: `${mailFromName} <${mailFromAddress}>`,
  },
};
