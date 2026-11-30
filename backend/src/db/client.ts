import '../config';
import { PrismaClient } from '@prisma/client';
import { NODE_ENV } from '../config';

const globalForPrisma = globalThis as unknown as { prisma: PrismaClient };

const prisma = globalForPrisma.prisma || new PrismaClient({
  log: NODE_ENV === 'development' ? ['error', 'warn'] : ['error'],
});

if (NODE_ENV !== 'production') globalForPrisma.prisma = prisma;

export default prisma;
