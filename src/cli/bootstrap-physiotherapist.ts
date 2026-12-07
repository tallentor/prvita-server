import { Prisma, UserRole, AccountStatus } from '@prisma/client';
import { hashPassword, isValidEmail, normalizeEmail } from '../auth/service.js';
import { prisma } from '../lib/prisma.js';

class BootstrapError extends Error {}

async function prompt(promptText: string, hideInput = false): Promise<string> {
  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    throw new BootstrapError('This command requires an interactive terminal.');
  }

  process.stdout.write(promptText);
  process.stdin.setEncoding('utf8');
  process.stdin.setRawMode(true);
  process.stdin.resume();

  return new Promise((resolve, reject) => {
    const characters: string[] = [];
    let settled = false;

    const cleanup = () => {
      process.stdin.off('data', onData);
      process.stdin.off('error', onError);
      process.stdin.setRawMode(false);
      process.stdout.write('\n');
      settled = true;
    };

    const onData = (chunk: string | Buffer) => {
      const input = typeof chunk === 'string' ? chunk : chunk.toString('utf8');
      for (const character of input) {
        if (character === '\u0003' || character === '\u0004') {
          cleanup();
          reject(new BootstrapError('Setup cancelled.'));
          return;
        }
        if (character === '\r' || character === '\n') {
          const value = characters.join('');
          cleanup();
          resolve(value);
          return;
        }
        if (character === '\u007f' || character === '\b') {
          if (characters.length > 0) {
            characters.pop();
            if (!hideInput) process.stdout.write('\b \b');
          }
          continue;
        }
        if (character >= ' ' && character !== '\u007f' && characters.length < 2048) {
          characters.push(character);
          if (!hideInput) process.stdout.write(character);
        }
      }
    };

    process.stdin.on('data', onData);
    const onError = (_error: Error) => {
      if (!settled) {
        cleanup();
        reject(new BootstrapError('Unable to read terminal input.'));
      }
    };
    process.stdin.once('error', onError);
  });
}

async function createInitialPhysiotherapist() {
  const existing = await prisma.user.findFirst({
    where: { role: UserRole.PHYSIOTHERAPIST },
    select: { id: true },
  });
  if (existing) throw new BootstrapError('A Physiotherapist account already exists. No changes were made.');

  const displayName = (await prompt('Administrator display name: ')).trim();
  if (!displayName || displayName.length > 160) {
    throw new BootstrapError('Display name must be between 1 and 160 characters.');
  }

  const email = normalizeEmail(await prompt('Administrator email: '));
  if (!isValidEmail(email)) throw new BootstrapError('Enter a valid email address.');

  const password = await prompt('Password (input hidden): ', true);
  const passwordConfirmation = await prompt('Confirm password (input hidden): ', true);
  if (password !== passwordConfirmation) throw new BootstrapError('Passwords do not match.');
  const passwordBytes = Buffer.byteLength(password, 'utf8');
  if (passwordBytes < 12 || passwordBytes > 1024) {
    throw new BootstrapError('Password must be between 12 and 1024 UTF-8 bytes.');
  }

  process.stdout.write('\nCreate the initial Physiotherapist account?\n');
  process.stdout.write(`  Name: ${displayName}\n  Email: ${email}\n`);
  const confirmation = await prompt('Type CREATE to continue: ');
  if (confirmation !== 'CREATE') throw new BootstrapError('Account creation cancelled. No changes were made.');

  const passwordHash = await hashPassword(password);
  await prisma.$transaction(async (transaction) => {
    // The role/status index allows InnoDB to lock the role range, including
    // its insertion gap, while the transaction performs the final check.
    await transaction.$queryRaw<Array<{ id: string }>>`
      SELECT id FROM users WHERE role = 'PHYSIOTHERAPIST' LIMIT 1 FOR UPDATE
    `;

    const alreadyProvisioned = await transaction.user.findFirst({
      where: { role: UserRole.PHYSIOTHERAPIST },
      select: { id: true },
    });
    if (alreadyProvisioned) {
      throw new BootstrapError('A Physiotherapist account already exists. No changes were made.');
    }

    const emailInUse = await transaction.user.findUnique({ where: { email }, select: { id: true } });
    if (emailInUse) throw new BootstrapError('An account already uses that email address. No changes were made.');

    await transaction.user.create({ data: {
      email,
      passwordHash,
      role: UserRole.PHYSIOTHERAPIST,
      status: AccountStatus.ACTIVE,
      displayName,
      passwordChangedAt: new Date(),
    } });
  }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });

  process.stdout.write('Initial Physiotherapist account created successfully.\n');
}

try {
  await createInitialPhysiotherapist();
} catch (error) {
  if (error instanceof BootstrapError) {
    console.error(error.message);
  } else {
    // Do not print ORM errors: diagnostic output could contain connection details.
    console.error('Bootstrap failed. Check database connectivity and configuration.');
  }
  process.exitCode = 1;
} finally {
  await prisma.$disconnect();
}
