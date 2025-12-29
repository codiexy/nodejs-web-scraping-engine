import { PrismaClient } from '@prisma/client';
import { Pool } from 'pg';
import { PrismaPg } from '@prisma/adapter-pg';
import type { Logger } from 'pino';
import { config } from '../../config/index.js';

let prisma: PrismaClient | null = null;
let pool: Pool | null = null;

export function getPrismaClient(logger?: Logger): PrismaClient {
  if (prisma) {
    return prisma;
  }

  try {
    // Use DATABASE_URL from config (supports both direct URL and constructed from individual params)
    // Prisma 7 requires datasourceUrl to be passed directly to the constructor
    if (!config.db.url) {
      throw new Error('DATABASE_URL is not configured');
    }

    // Set it in process.env - Prisma 7 reads from environment or prisma.config.ts
    process.env.DATABASE_URL = config.db.url;

    // Prisma 7 requires an adapter for standard database connections
    // Create a PostgreSQL pool and adapter
    if (!pool) {
      pool = new Pool({ connectionString: config.db.url });
    }
    const adapter = new PrismaPg(pool);

    prisma = new PrismaClient({
      adapter,
      log: logger
        ? [
            { emit: 'event', level: 'query' },
            { emit: 'event', level: 'error' },
            { emit: 'event', level: 'warn' },
          ]
        : [],
    });

    if (logger) {
      prisma.$on('query' as never, (e: any) => {
        logger.debug({ query: e.query, params: e.params, duration: e.duration }, 'Prisma query');
      });

      prisma.$on('error' as never, (e: any) => {
        logger.error({ error: e.message }, 'Prisma error');
      });

      prisma.$on('warn' as never, (e: any) => {
        logger.warn({ warning: e.message }, 'Prisma warning');
      });
    }

    return prisma;
  } catch (error) {
    if (logger) {
      logger.error(
        {
          error: error instanceof Error ? error.message : String(error),
          errorStack: error instanceof Error ? error.stack : undefined,
          databaseUrl: config.db.url ? '***configured***' : 'not configured',
        },
        'Failed to initialize Prisma client'
      );
    }
    throw error;
  }
}

export async function closePrismaClient(): Promise<void> {
  if (prisma) {
    await prisma.$disconnect();
    prisma = null;
  }
  if (pool) {
    await pool.end();
    pool = null;
  }
}

