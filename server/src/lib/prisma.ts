// #secure
import { PrismaClient } from '@prisma/client';

/** Single shared client; connection string comes from DATABASE_URL (never hardcoded). */
export const prisma = new PrismaClient({
  log: [{ emit: 'event', level: 'error' }],
  errorFormat: 'minimal',
});
// #secure
